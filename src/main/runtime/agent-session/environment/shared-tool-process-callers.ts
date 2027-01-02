// A chat whose tools run in a process other chats share gets a token in place of its identity. Tokens
// live only in memory: this run's, and, for a chat whose agent its daemon start keeps, that start's,
// which hands it back to a restarted app. Any other token from a closed chat or an earlier run names
// no one.
import { createHash, randomBytes } from 'node:crypto'
import { BOT_TOOLS_TOKEN_ENV } from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  sharedToolProcessSessionEnv,
  type CheckSharedToolProcessCaller,
  type SharedToolProviderRequest,
  type SharedToolProcessConfig
} from './shared-tool-process-session-env'
import type { ToolRelayFrontCaller } from '../../../daemon/protocol/daemon-tool-relay-front-protocol'
import {
  providerRelayFrontSpawnToken,
  stageProviderRelayFrontCaller
} from '../../../provider-relay/provider-relay-front-pins'

const callers = new Map<string, Readonly<Record<string, string>>>()
const callerChecks = new Map<string, CheckSharedToolProcessCaller>()

/** Each kept chat's caller, the one its daemon start holds for its agent's tools. */
const keptCallers = new Map<string, ToolRelayFrontCaller>()

const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex')

/** A kept agent's caller, as its daemon start handed it back to this run. */
export function restoreKeptSharedToolCaller(chatKey: string, kept: ToolRelayFrontCaller): void {
  const replaced = keptCallers.get(chatKey)
  if (replaced && replaced.token !== kept.token) {
    callers.delete(hashToken(replaced.token))
  }
  keptCallers.set(chatKey, kept)
  callers.set(hashToken(kept.token), kept.caller)
}

/**
 * The chat's kept caller names no one from now on: its agent's relay was closed, or the daemon
 * start no longer holds it. With `token`, only while the chat's kept caller is still that one.
 */
export function forgetKeptSharedToolChat(chatKey: string, token?: string): void {
  const kept = keptCallers.get(chatKey)
  if (kept && (token === undefined || kept.token === token)) {
    keptCallers.delete(chatKey)
    callers.delete(hashToken(kept.token))
  }
}

/** The owner's grant was revoked: its kept chats' callers name no one from now on. */
export function forgetKeptSharedToolCallers(owner: string): void {
  for (const [chatKey, kept] of keptCallers) {
    if (kept.owner === owner) {
      keptCallers.delete(chatKey)
      callers.delete(hashToken(kept.token))
    }
  }
}

/** The caller identity a token was issued for; null for a token this run never issued or ended. */
export function sharedToolProcessCaller(token: string): Readonly<Record<string, string>> | null {
  return callers.get(hashToken(token)) ?? null
}

export async function checkSharedToolProcessCaller(token: string, callerPid?: number) {
  const key = hashToken(token)
  const check = callerChecks.get(key)
  if (check) {
    if (callerPid === undefined || !(await check(callerPid))) {
      return null
    }
    // A host change or invalidation during the await replaces the check; the captured one no longer speaks.
    if (callerChecks.get(key) !== check) {
      return null
    }
  }
  return callers.get(key) ?? null
}

/** One launched child's token, from spawn until its process exits (`end`). */
export class SharedToolProcessSession {
  private withdraw: Promise<(() => Promise<void>) | null> | null = null
  private ended = false
  /** The chat whose daemon start keeps this token with its agent. */
  private keptFor: string | null = null
  /** Handed to the spawn, but the chat's kept caller only once this launch's agent started. */
  private pendingKeep: { chatKey: string; kept: ToolRelayFrontCaller } | null = null
  private providerSessionId: string | undefined
  private providerRequest: SharedToolProviderRequest | undefined
  private callerBindingRevision = 0

  private constructor(
    private readonly token: string,
    private readonly key: string,
    private readonly sealed: Readonly<Record<string, string>>,
    private readonly tools: Readonly<Record<string, string | null>>,
    private readonly config: Pick<SharedToolProcessConfig, 'publishSessionEnv' | 'bindCaller'>,
    private readonly agentVersion: string | undefined
  ) {}

  /** A token for a launch whose tools run in a shared process; null for any other launch. */
  static forLaunch(
    spec: { sharedToolProcess?: Pick<SharedToolProcessConfig, 'publishSessionEnv' | 'bindCaller'> },
    sealed: Readonly<Record<string, string>>,
    agentVersion?: string,
    visualsPrompt?: string
  ): SharedToolProcessSession | null {
    if (!spec.sharedToolProcess) {
      return null
    }
    const token = randomBytes(32).toString('base64url')
    const { caller, tools } = sharedToolProcessSessionEnv(sealed, token, visualsPrompt)
    const key = hashToken(token)
    callers.set(key, caller)
    return new SharedToolProcessSession(
      token,
      key,
      sealed,
      tools,
      spec.sharedToolProcess,
      agentVersion
    )
  }

  /**
   * The chat's kept caller, for its agent its daemon start kept running: the same token its tools
   * already hold. Null when none is kept for the chat.
   */
  static reattached(
    spec: { sharedToolProcess?: Pick<SharedToolProcessConfig, 'publishSessionEnv' | 'bindCaller'> },
    sealed: Readonly<Record<string, string>>,
    chatKey: string,
    agentVersion?: string,
    visualsPrompt?: string
  ): SharedToolProcessSession | null {
    const kept = keptCallers.get(chatKey)
    if (!spec.sharedToolProcess || !kept) {
      return null
    }
    const { tools } = sharedToolProcessSessionEnv(sealed, kept.token, visualsPrompt)
    const key = hashToken(kept.token)
    callers.set(key, kept.caller)
    const session = new SharedToolProcessSession(
      kept.token,
      key,
      sealed,
      tools,
      spec.sharedToolProcess,
      agentVersion
    )
    session.keptFor = chatKey
    return session
  }

  /**
   * Hands this token to the daemon start the chat's launch is pinned to, with the agent's spawn, so
   * a restarted app gets it back; false (it lives in this run only) when the launch has no front.
   */
  keepWith(chatKey: string, owner: string): boolean {
    const caller = callers.get(this.key)
    const kept = caller ? { owner, token: this.token, caller: { ...caller } } : null
    const launch = { chatKey, spawnToken: providerRelayFrontSpawnToken(this.sealed) }
    if (
      this.ended ||
      this.config.bindCaller ||
      !kept ||
      !stageProviderRelayFrontCaller(launch, kept)
    ) {
      return false
    }
    // A reattach keeps the chat's kept caller as it is: the agent already holds that token.
    this.pendingKeep = { chatKey, kept }
    return true
  }

  /** This launch's own agent started: its token is the chat's kept caller from now on. */
  started(): void {
    const pending = this.pendingKeep
    this.pendingKeep = null
    if (!pending || this.ended) {
      return
    }
    keptCallers.set(pending.chatKey, pending.kept)
    this.keptFor = pending.chatKey
  }

  /** Another session took this launch's place (a reattach reuses its kept one): its token goes. */
  discard(): void {
    this.ended = true
    callers.delete(this.key)
    callerChecks.delete(this.key)
    this.forgetKept()
  }

  /** `opened` once its session's tools have their identity. A chat that fails to publish keeps no
   *  identity and refuses; a bot's session doesn't start, since without its token it would pass as
   *  the owner, past the bot's own limits. */
  async publishFor<T extends { link?: { handle: { nativeId: string } } }>(
    opened: T,
    request?: SharedToolProviderRequest
  ): Promise<T> {
    await this.publish(opened.link?.handle.nativeId, request)
    return opened
  }

  private async publish(
    providerSessionId: string | undefined,
    request: SharedToolProviderRequest | undefined
  ): Promise<void> {
    if (this.ended || this.withdraw || providerSessionId === undefined) {
      return
    }
    this.providerSessionId = providerSessionId
    this.providerRequest = request
    const { bindCaller, publishSessionEnv } = this.config
    const mustReach = this.sealed[BOT_TOOLS_TOKEN_ENV] !== undefined
    const published = (async () => {
      if (bindCaller) {
        const revision = ++this.callerBindingRevision
        callerChecks.set(this.key, async () => false)
        if (!request) {
          throw new Error('The provider connection cannot bind its tool caller')
        }
        const check = await bindCaller(providerSessionId, request)
        if (this.ended) {
          return null
        }
        if (revision === this.callerBindingRevision) {
          callerChecks.set(this.key, check)
        }
      }
      return publishSessionEnv({
        env: this.sealed,
        providerSessionId,
        values: this.tools,
        live: () => !this.ended,
        mustReach,
        ...(this.agentVersion ? { agentVersion: this.agentVersion } : {})
      })
    })()
    this.withdraw = published.catch((error: unknown) => {
      console.warn('[agent-session] Could not give a shared tool process its session', error)
      return null
    })
    await (mustReach ? published : this.withdraw)
  }

  /** The provider host moved on the same connection: bind the same token to the new authoritative
   *  host, replacing the old check before verifying it. A failed refresh stays fail-closed and
   *  rejects so the caller can retry it. */
  async rebindCaller(): Promise<void> {
    const bindCaller = this.config.bindCaller
    if (this.ended || !bindCaller || this.providerSessionId === undefined) {
      return
    }
    const revision = ++this.callerBindingRevision
    callerChecks.set(this.key, async () => false)
    const request = this.providerRequest
    if (!request) {
      throw new Error('The provider connection cannot rebind its tool caller')
    }
    const check = await bindCaller(this.providerSessionId, request)
    if (!this.ended && revision === this.callerBindingRevision) {
      callerChecks.set(this.key, check)
    }
  }

  /** The authoritative host is unknown: keep the token but accept no unverified caller PID. */
  invalidateCallerBinding(): void {
    if (this.ended || !this.config.bindCaller) {
      return
    }
    this.callerBindingRevision += 1
    if (this.providerSessionId !== undefined) {
      callerChecks.set(this.key, async () => false)
    }
  }

  end(): void {
    if (this.ended) {
      return
    }
    this.ended = true
    this.callerBindingRevision += 1
    callers.delete(this.key)
    callerChecks.delete(this.key)
    this.forgetKept()
    void this.withdrawPublished()
  }

  private forgetKept(): void {
    if (this.keptFor !== null && keptCallers.get(this.keptFor)?.token === this.token) {
      keptCallers.delete(this.keptFor)
    }
  }

  private async withdrawPublished(): Promise<void> {
    const withdraw = await this.withdraw
    await withdraw?.().catch((error: unknown) => {
      console.warn('[agent-session] Could not withdraw a shared tool process session', error)
    })
  }
}
