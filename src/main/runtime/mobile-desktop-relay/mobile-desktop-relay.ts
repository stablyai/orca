import { openRelayedPhoneSocket } from './relayed-phone-socket'
import { PHONE_RELAY_CONNECT_BUDGET_MS } from '../../../shared/remote-runtime/recipe-vm-wake'
import { randomUUID } from 'node:crypto'
import type { RpcRequest } from '../rpc/core'
import type { RemoteRuntimeClientError } from '../../../shared/remote-runtime/remote-runtime-client-error'
import {
  failure,
  linkKey,
  RelayLink,
  relayedRequestAsk,
  relayLinkOpenBudgetMs,
  relayError,
  unavailable,
  type OpenedRelayLink,
  type RelayedPhone,
  type RelayedRequestAsk,
  type RelayedRequestTags
} from './mobile-desktop-relay-link'
import { applyRelayedGenerationCancellation } from './relay-generation-cancellation'
import { DelegatedPhoneGrantCache, type ListRelayedPhones } from './delegated-phone-grant-cache'
import { RuntimeClientHostWatch } from './runtime-client-host-watch'
import type { RelayedRuntimeClients } from './relayed-runtime-clients'
import type { RelayedPhoneServers } from './relayed-phone-servers'
import { localHostedBrowserPageRequest } from './hosted-browser-page-route'
import {
  relayedStatusRewriter,
  type MobileDesktopRelayHost,
  type MobileDesktopRelayHosts
} from './mobile-desktop-relay-hosts'
import { RelayedBinaryLanes } from './relayed-binary-lanes'
import {
  declareRelayedPhoneCapabilities,
  rewriteRelayedPhoneRequest,
  withRelayedDesktopDefaults,
  type RelayedDesktopDefaults
} from './relayed-phone-frames'
import { relayRefusalCode } from './relayed-access-refusal'

const RELAY_CONNECT_TIMEOUT_MS = PHONE_RELAY_CONNECT_BUDGET_MS

/** One socket per (phone connection, configured server), authenticated with memory-only delegated phone grants.
 * Forward execution-host methods only; old servers require an update, and revocation lasts until the next sync.
 * Replies stay opaque except stream-id renumbering; replace every upstream desktop-token occurrence. */
export class MobileDesktopRelay {
  private readonly links = new Map<string, RelayLink>()
  readonly binaryLanes = new RelayedBinaryLanes((link, error) => this.endLink(link, error))
  private readonly grants: DelegatedPhoneGrantCache
  private readonly stopRetirementWatch: () => void
  readonly runtimeHosts: RuntimeClientHostWatch

  constructor(
    private readonly options: RelayedDesktopDefaults & {
      hosts: MobileDesktopRelayHosts
      listPhones: ListRelayedPhones
      runtimeClients?: RelayedRuntimeClients
      relayedPhoneServers: RelayedPhoneServers
      allocateStreamId: () => number
      trackWorkspaceRemoval?: (
        environmentId: string,
        sshTargetId?: string
      ) => ((reply: unknown) => void) | undefined
      prepareBrowserHost?: (host: MobileDesktopRelayHost) => Promise<string | null>
    }
  ) {
    this.grants = new DelegatedPhoneGrantCache(
      options.hosts,
      options.listPhones,
      options.relayedPhoneServers
    )
    this.runtimeHosts = new RuntimeClientHostWatch(options, this.links, this.grants, (link, why) =>
      this.endLink(link, why)
    )
    this.stopRetirementWatch = options.hosts.onEnvironmentRetired((environmentId) =>
      this.retireEnvironment(environmentId)
    )
  }

  dispose(): void {
    this.stopRetirementWatch()
    this.runtimeHosts.dispose()
    for (const link of this.links.values()) {
      this.endLink(link, unavailable('The paired desktop stopped relaying.'))
    }
    this.grants.dispose()
  }

  localRequestFor(request: RpcRequest, environmentId: string): RpcRequest | null {
    const { hostsBrowserPage } = this.options.hosts
    return localHostedBrowserPageRequest(request, environmentId, hostsBrowserPage)
  }

  async forward(
    phone: RelayedPhone,
    environmentId: string,
    request: Pick<RpcRequest, 'id' | 'method' | 'params' | 'binaryChannel'> & {
      idlePassive?: unknown
    } & RelayedRequestTags,
    frame: string
  ): Promise<void> {
    const refusal = this.binaryLanes.refusal(phone, request)
    if (refusal) {
      return phone.reply(refusal, request.method)
    }
    const redeem = request.method === 'bots.access.redeem'
    let link: RelayLink
    try {
      link = await this.linkFor(phone, environmentId, request.method, relayedRequestAsk(request))
      if (!this.isCurrent(link)) {
        throw unavailable('The server connection was reset.')
      }
    } catch (error) {
      const refusal = relayError(error, 'The server connection was reset.')
      const target = redeem ? environmentId : undefined
      const code = relayRefusalCode(refusal, request.method)
      return phone.reply(failure(request.id, code, refusal.message, target), request.method)
    }
    if (!this.binaryLanes.claim(link, request)) {
      return
    }
    const redemption = link.replies.noteForwarded(request.id, {
      method: request.method,
      onBinaryChannel: phone.delegatedScope === 'runtime' && request.binaryChannel !== undefined,
      browserScreencast:
        request.method === 'status.get'
          ? () => Boolean(this.options.hosts.browserHostClientId?.(environmentId))
          : undefined,
      rewriteStatusResult: relayedStatusRewriter(this.options.hosts, request.method)
    })
    const pendingGeneration = applyRelayedGenerationCancellation({
      registry: link.pendingGenerations,
      replies: link.replies,
      request,
      frame,
      isCurrent: () => this.isCurrent(link),
      replyPhone: (reply, method) => phone.reply(reply, method)
    })
    link.opened.then(
      async ({ socket, hostToken, host }) => {
        // An opening link may already have ended and answered; never send its request late.
        if (!this.isCurrent(link) || pendingGeneration?.canceled) {
          this.binaryLanes.release(link, request.id)
          if (pendingGeneration) {
            link.pendingGenerations.clear(pendingGeneration)
          }
          return
        }
        let outgoing = withRelayedDesktopDefaults(
          rewriteRelayedPhoneRequest(frame, phone.deviceToken, hostToken),
          request.method,
          environmentId,
          phone.deviceId,
          this.options
        )
        try {
          const { runRelayedRequestPreflight } = await import('./relayed-request-preflight')
          const preflightFrame = await runRelayedRequestPreflight({
            hosts: this.options.hosts,
            prepareBrowserHost: this.options.prepareBrowserHost,
            link,
            request,
            background: request.idlePassive === true,
            outgoing,
            socket,
            host,
            pendingGeneration,
            isCurrent: () => this.isCurrent(link),
            timeoutMs: RELAY_CONNECT_TIMEOUT_MS
          })
          if (preflightFrame === null || !this.isCurrent(link) || pendingGeneration?.canceled) {
            return this.binaryLanes.release(link, request.id)
          }
          outgoing = preflightFrame
        } finally {
          if (pendingGeneration) {
            link.pendingGenerations.clear(pendingGeneration)
          }
        }
        if (!socket.send(outgoing)) {
          this.endLink(link, unavailable('The server connection could not take the request.'))
        } else if (request.method === 'worktree.rm') {
          const settle = this.options.trackWorkspaceRemoval?.(environmentId, host.sshTargetId)
          if (settle) {
            link.replies.observeReply(request.id, settle)
          }
        } else if (redemption) {
          redemption.forwarded = true
        }
      },
      () => {}
    )
  }

  /** Mirrors a phone's capability update to every server socket that phone has open. */
  forwardClientCapabilities(connectionId: string, frame: string): void {
    for (const link of this.links.values()) {
      if (link.phone.connectionId !== connectionId) {
        continue
      }
      // The phone already has the desktop reply for its original id.
      const id = `relay-capabilities:${randomUUID()}`
      link.replies.noteForwarded(id, { swallowReplies: true })
      link.opened.then(
        ({ socket, hostToken }) => {
          if (
            this.isCurrent(link) &&
            !socket.send(
              declareRelayedPhoneCapabilities(
                rewriteRelayedPhoneRequest(frame, link.phone.deviceToken, hostToken, id),
                link.phone.delegatedScope
              )
            )
          ) {
            this.endLink(link, unavailable('The server connection could not take the request.'))
          }
        },
        () => {}
      )
    }
  }

  closePhoneConnection(connectionId: string): void {
    this.runtimeHosts.connectionClosed(connectionId)
    for (const link of this.links.values()) {
      if (link.phone.connectionId === connectionId) {
        this.endLink(link, null)
      }
    }
    // Last: ending a link records its closed channels under this socket again.
    this.binaryLanes.forgetSocket(connectionId)
  }

  retireEnvironment(environmentId: string): void {
    this.grants.delete(environmentId)
    for (const link of this.links.values()) {
      if (link.environmentId === environmentId) {
        link.retire(() => this.endLink(link, unavailable('The server connection was reset.')))
      }
    }
  }

  phonesChanged(): void {
    this.grants.phonesChanged()
  }

  // The request that opens a link decides whether it may wake a recipe VM behind the server.
  private async linkFor(
    phone: RelayedPhone,
    environmentId: string,
    method: string,
    ask: RelayedRequestAsk
  ): Promise<RelayLink> {
    const key = linkKey(phone.connectionId, environmentId)
    for (let existing = this.links.get(key); existing; existing = this.links.get(key)) {
      let endedHere = false
      const carries = await existing.carries(
        method,
        this.options.hosts,
        (refusal) => {
          if (this.links.get(key) === existing) {
            endedHere = true
            this.endLink(existing, refusal)
          }
        },
        ask
      )
      const current = this.links.get(key)
      if (current !== existing && !(endedHere && !current)) {
        if (!current) {
          throw unavailable('The server connection was reset.')
        }
        continue
      }
      if (carries) {
        return existing
      }
      break
    }
    // Closed mid-routing: closePhoneConnection already ran, so nothing would end a new link.
    if (phone.connected?.() === false) {
      throw unavailable('The relayed request was cancelled.')
    }
    const link = new RelayLink(
      environmentId,
      phone,
      this.options.allocateStreamId,
      (opening) => this.open(opening, method, ask),
      relayLinkOpenBudgetMs(phone, ask.background)
    )
    link.opened.catch((error: unknown) => this.endLink(link, relayError(error, String(error))))
    this.links.set(linkKey(phone.connectionId, environmentId), link)
    return link
  }

  private async open(
    link: RelayLink,
    openingMethod: string,
    ask: RelayedRequestAsk
  ): Promise<OpenedRelayLink> {
    const host = await link.setup.within(link.prepare(this.options.hosts, openingMethod, ask))
    if (!host) {
      throw unavailable('The server is not configured on this computer.')
    }
    const { grant, refused } = await this.runtimeHosts.grantForOpen(link, host, () =>
      this.isCurrent(link)
    )
    return openRelayedPhoneSocket(
      link,
      host,
      grant,
      { refused },
      () => this.isCurrent(link),
      (error) => this.endLink(link, error)
    )
  }

  private isCurrent(link: RelayLink): boolean {
    return this.links.get(linkKey(link.phone.connectionId, link.environmentId)) === link
  }

  private endLink(link: RelayLink, error: RemoteRuntimeClientError | null): void {
    if (!this.isCurrent(link)) {
      return
    }
    this.links.delete(linkKey(link.phone.connectionId, link.environmentId))
    link.pendingGenerations.abortAll()
    link.abortController.abort()
    link.opened.then(
      ({ socket }) => socket.close(),
      () => {}
    )
    link.endRequests(error)
  }
}
