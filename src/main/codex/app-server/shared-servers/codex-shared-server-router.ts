import { BoundedMap } from '#shared/collections/bounded-map'
import type { CodexAppServerServerRequest } from '../codex-app-server-connection-types'
import {
  codexChildThreadIdsInItem,
  codexFrameThreadId,
  codexSharedFrameParams,
  codexSubagentParentThreadId,
  field,
  type CodexSharedServerFrame
} from './codex-shared-server-frames'
import type { CodexSharedServerLease } from './codex-shared-server-lease'
import { CodexSharedServerUnrouted } from './codex-shared-server-unrouted'
import type { CodexSharedServerRequests } from './codex-shared-server-requests'

const MAX_RETIRED_THREADS = 4_096
const MARKETPLACE_WARNING_WINDOW_MS = 60_000
/** The only server requests Codex sends without a thread; both are per account, and a server
 *  never serves two accounts, so any chat on it may answer. */
const SERVER_WIDE_REQUESTS: ReadonlySet<string> = new Set([
  'account/chatgptAuthTokens/refresh',
  'attestation/generate'
])
/** How long Codex waits on each (its own deadlines): with no chat open, a relayed server answers
 *  only then, so the daemon's copy clears without answering one Codex still waits on. */
const SERVER_WIDE_REQUEST_DEADLINES_MS: Readonly<Record<string, number>> = {
  'account/chatgptAuthTokens/refresh': 10_000,
  'attestation/generate': 100
}

/** Notifications Codex sends without a thread that are about the account or the server itself,
 *  so every chat would have had its own copy. Any other threadless notification may carry one
 *  chat's content in a shape the router can't read, so it reaches no chat. */
const SERVER_WIDE_NOTIFICATIONS: ReadonlySet<string> = new Set([
  'skills/changed',
  'mcpServer/oauthLogin/completed',
  'mcpServer/startupStatus/updated',
  'account/updated',
  'account/gatewayOAuth/changed',
  'account/rateLimits/updated',
  'account/login/completed',
  'app/list/updated',
  'remoteControl/status/changed',
  'externalAgentConfig/import/progress',
  'externalAgentConfig/import/completed',
  'modelProvider/authRecoveryStarted',
  'modelProvider/authRecoveryCompleted',
  'deprecationNotice',
  'configWarning',
  'warning',
  'windows/worldWritableWarning',
  'windowsSandbox/setupCompleted'
])

/** Which chat owns each thread on one server, and where each frame goes. */
export class CodexSharedServerRouter {
  private readonly marketplaceWarnings = new BoundedMap<string, { leaseId: string; at: number }>({
    maxEntries: 32,
    maxBytes: 32 * 1024,
    sizeOf: (_, message) => message.length * 2
  })
  private readonly owners = new Map<string, CodexSharedServerLease>()
  private readonly retired = new Set<string>()
  private readonly unrouted: CodexSharedServerUnrouted

  constructor(
    private readonly leases: () => Iterable<CodexSharedServerLease>,
    /** Answers a server request no chat can take, so Codex doesn't wait on it. */
    private readonly refuse: (frame: CodexSharedServerFrame) => void,
    /** A relayed server's requests: a thread's wait for its chat, never refused. */
    private readonly requestsOf: () => CodexSharedServerRequests | undefined = () => undefined
  ) {
    this.unrouted = new CodexSharedServerUnrouted(refuse, () =>
      [...leases()].some((lease) => lease.pendingOpens.size > 0)
    )
  }

  private get requests(): CodexSharedServerRequests | undefined {
    return this.requestsOf()
  }

  openSettled(): void {
    this.unrouted.openSettled()
  }

  isClaimed(threadId: string): boolean {
    return this.owners.has(threadId)
  }

  heldThreads(lease: CodexSharedServerLease): Set<string> {
    return new Set(this.owners.keys().filter((id) => this.heldByOther(id, lease)))
  }

  heldByOther(threadId: string, lease: CodexSharedServerLease): boolean {
    const owner = this.owners.get(threadId)
    return owner !== undefined && owner !== lease
  }

  /** `opened`: claimed by a thread open's reply, the only claim that can find its early frames
   *  dropped; a helper's lost frames don't cost its parent chat its running turn. */
  claim(threadId: string, lease: CodexSharedServerLease, opened = false, history = false): void {
    // Ended (a claim before it may have handed it back): the thread waits for the chat's reopen. A
    // closing chat still takes the helpers it announces, so its close interrupts them too.
    if (!lease.routable) {
      return
    }
    const previous = this.owners.get(threadId)
    if (previous && previous !== lease) {
      // One writer per thread: a live chat keeps a helper another chat's frame names.
      if (previous.routable) {
        return
      }
      previous.threads.delete(threadId)
    }
    this.owners.set(threadId, lease)
    lease.threads.add(threadId)
    if (!history) {
      lease.liveThreads.add(threadId)
    }
    // A chat that let this thread go no longer stops its turns: they are the new owner's now.
    for (const other of this.leases()) {
      if (other !== lease) {
        other.abandonedThreads.delete(threadId)
      }
    }
    this.retired.delete(threadId)
    for (const frame of this.unrouted.take(threadId)) {
      lease.liveThreads.add(threadId)
      // A held frame can name helpers of its own; claim them (and replay theirs) before delivery.
      if (frame.kind === 'notification') {
        this.discover(frame.method, frame.params)
      }
      lease.deliver(frame)
    }
    // Its early frames were dropped to bound memory: the chat reopens it from Codex's history
    // rather than run on with events missing.
    const lost = this.unrouted.takeLost(threadId)
    if (lost) {
      lease.liveThreads.add(threadId)
    }
    if (lost && opened) {
      lease.shed()
    }
    for (const frame of this.requests?.takeFor(threadId) ?? []) {
      this.requests?.delivered(frame, lease)
      lease.deliver(frame)
    }
  }

  /** The chat left stopping nothing: its threads go unclaimed (not retired) for a later chat. */
  leave(lease: CodexSharedServerLease): void {
    for (const threadId of lease.threads) {
      if (this.owners.get(threadId) === lease) {
        this.owners.delete(threadId)
      }
    }
    lease.threads.clear()
    this.requests?.returned(lease)
  }

  isRetired(threadId: string): boolean {
    return this.retired.has(threadId)
  }

  /** Drops one thread this chat claimed but no longer wants (a resume its caller gave up on). */
  unclaim(threadId: string, lease: CodexSharedServerLease): void {
    if (this.owners.get(threadId) === lease) {
      this.owners.delete(threadId)
      lease.threads.delete(threadId)
    }
  }

  /** Drops the chat's threads from routing; their late frames are refused. */
  release(lease: CodexSharedServerLease): string[] {
    const threads = [...lease.threads]
    for (const threadId of threads) {
      if (this.owners.get(threadId) === lease) {
        this.owners.delete(threadId)
        this.retire(threadId)
      }
    }
    lease.threads.clear()
    return threads
  }

  retire(threadId: string): void {
    this.retired.add(threadId)
    if (this.retired.size > MAX_RETIRED_THREADS) {
      const oldest = this.retired.values().next()
      if (!oldest.done) {
        this.retired.delete(oldest.value)
      }
    }
  }

  onNotification(method: string, params: unknown, replayed = false): void {
    if (method === 'serverRequest/resolved') {
      this.requests?.resolved(params)
    }
    this.discover(method, params)
    this.route({ kind: 'notification', method, params, ...(replayed ? { replayed: true } : {}) })
  }

  /** Helper threads this frame hands to its parent's chat. */
  private discover(method: string, params: unknown): void {
    this.claimAnnouncedChildren(method, params)
    if (method === 'thread/started') {
      const parent = codexSubagentParentThreadId(params)
      const threadId = codexFrameThreadId(params)
      const owner = parent ? this.owners.get(parent) : undefined
      if (threadId && owner?.routable && this.owners.get(threadId) !== owner) {
        this.claim(threadId, owner)
      }
    }
  }

  onServerRequest(request: CodexAppServerServerRequest): void {
    this.route({ kind: 'request', request })
  }

  clear(): void {
    this.marketplaceWarnings.clear()
    this.unrouted.clear()
    this.owners.clear()
    this.requests?.clear()
  }

  /** A parent's item naming a helper hands that helper to the parent's chat. */
  private claimAnnouncedChildren(method: string, params: unknown): void {
    if (!method.startsWith('item/')) {
      return
    }
    const parent = codexFrameThreadId(params)
    const owner = parent ? this.owners.get(parent) : undefined
    if (!owner?.routable) {
      return
    }
    for (const child of codexChildThreadIdsInItem(field(params, 'item'))) {
      if (this.owners.get(child) !== owner) {
        this.claim(child, owner)
      }
    }
  }

  private route(frame: CodexSharedServerFrame): void {
    // A copy of a request held or settled here (a resume's or an attach's replay) is dropped.
    if (frame.kind === 'request' && this.requests && !this.requests.admit(frame)) {
      return
    }
    const threadId = codexFrameThreadId(codexSharedFrameParams(frame))
    if (threadId === null) {
      this.routeServerWide(frame)
      return
    }
    const owner = this.owners.get(threadId)
    if (owner) {
      owner.liveThreads.add(threadId)
      if (frame.kind === 'request') {
        this.requests?.delivered(frame, owner)
      }
      owner.deliver(frame)
      return
    }
    if (this.retired.has(threadId)) {
      this.refuse(frame)
      return
    }
    // It waits for the chat that claims its thread; only its other frames expire unclaimed.
    if (frame.kind === 'request' && this.requests) {
      return
    }
    this.unrouted.hold(threadId, frame)
  }

  /** A frame no handler could read goes only to the chat that owns the thread it names, in order
   *  behind that chat's queue: raw content never reaches another chat. False when no chat took it. */
  onUnhandledFrame(frameKind: string, payload: unknown): boolean {
    const frame: CodexSharedServerFrame = { kind: 'unhandled', frameKind, payload }
    const threadId = codexFrameThreadId(codexSharedFrameParams(frame))
    const owner = threadId === null ? undefined : this.owners.get(threadId)
    owner?.liveThreads.add(threadId!)
    owner?.deliver(frame)
    return owner !== undefined
  }

  /** Account and rate-limit frames: each chat would have had its own copy from its own server. */
  private routeServerWide(frame: CodexSharedServerFrame): void {
    if (frame.kind === 'request') {
      // Any other request without a thread can't be tied to a chat; none may answer another's. A
      // reading chat answers first, so one paused chat can't hold the account's request.
      const open = SERVER_WIDE_REQUESTS.has(frame.request.method)
        ? [...this.leases()].filter((lease) => lease.open)
        : []
      const first = open.find((lease) => lease.reading) ?? open[0]
      if (first) {
        first.deliver(frame)
      } else if (this.requests) {
        const deadline = SERVER_WIDE_REQUEST_DEADLINES_MS[frame.request.method] ?? 0
        setTimeout(() => this.refuse(frame), deadline).unref?.()
      } else {
        this.refuse(frame)
      }
      return
    }
    if (frame.kind !== 'notification' || !SERVER_WIDE_NOTIFICATIONS.has(frame.method)) {
      console.warn('[codex-shared-server] threadless frame reached no chat', frameMethod(frame))
      return
    }
    if (frame.method === 'warning') {
      const message = field(frame.params, 'message')
      if (
        typeof message === 'string' &&
        message.startsWith('Codex could not update marketplace `')
      ) {
        this.routeMarketplaceWarning(frame, message)
        return
      }
    }
    for (const lease of this.leases()) {
      if (frame.method === 'skills/changed') {
        lease.skillGeneration++
      }
      lease.deliver(frame)
    }
  }

  /** One background update belongs to the server. Keep its full diagnostic in one chat. */
  private routeMarketplaceWarning(frame: CodexSharedServerFrame, message: string): void {
    const open = [...this.leases()].filter((lease) => lease.open && !lease.handedOff)
    const previous = this.marketplaceWarnings.peek(message)
    const now = performance.now()
    if (
      previous &&
      now - previous.at < MARKETPLACE_WARNING_WINDOW_MS &&
      open.some((lease) => lease.id === previous.leaseId)
    ) {
      return
    }
    const recipient = open.find((lease) => lease.reading) ?? open[0]
    if (recipient) {
      this.marketplaceWarnings.set(message, { leaseId: recipient.id, at: now })
      recipient.deliver(frame)
    }
  }
}

function frameMethod(frame: CodexSharedServerFrame): string {
  return frame.kind === 'notification'
    ? frame.method
    : frame.kind === 'request'
      ? frame.request.method
      : frame.frameKind
}
