// A chat whose tools run in a process other chats share gets a token in place of its identity. Tokens
// live only in memory: this run's, and, for a chat whose agent its daemon start keeps, that start's,
// which hands it back to a restarted app. Any other token from a closed chat or an earlier run names
// no one.
import { createHash, randomBytes } from 'node:crypto'
import { BOT_TOOLS_TOKEN_ENV } from '../../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  sharedToolProcessSessionEnv,
  type PublishSharedToolProcessSessionEnv
} from './shared-tool-process-session-env'
import type { ToolRelayFrontCaller } from '../../../daemon/protocol/daemon-tool-relay-front-protocol'
import {
  providerRelayFrontSpawnToken,
  stageProviderRelayFrontCaller
} from '../../../provider-relay/provider-relay-front-pins'

const callers = new Map<string, Readonly<Record<string, string>>>()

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

/** Each chat's voice call, by its session: the token its copy in a terminal trades for the chat. */
const chatCalls = new Map<string, string>()
/** Monotonic sequence per session so a superseded async mint never replaces a newer call's token. */
const chatCallRequestSeq = new Map<string, number>()
/** Active chat-call token key -> owning session id (for host-side teardown when its PTY exits). */
const chatCallSessionOfKey = new Map<string, string>()
/** Local PTY id -> chat-call token key injected into it, retired automatically on PTY teardown. */
const chatCallKeyOfPty = new Map<string, string>()

/** Marks the start of a chat-call token issuance before any async work; pass the returned seq to
 *  `issueChatCallToken` so a late completion never overwrites a successor's token. */
export function beginChatCallTokenRequest(sessionId: string): number {
  const next = (chatCallRequestSeq.get(sessionId) ?? 0) + 1
  chatCallRequestSeq.set(sessionId, next)
  return next
}

/**
 * A token naming `caller` for the copy of a chat that places its voice call: the copy runs in a
 * terminal, which never inherits a chat's identity, so it trades this instead. One per chat; a new
 * call's token ends the last one. When `requestSeq` is supplied and a newer request has already
 * begun for `sessionId`, returns null without disturbing the newer call.
 */
export function issueChatCallToken(
  sessionId: string,
  caller: Readonly<Record<string, string>>
): string
export function issueChatCallToken(
  sessionId: string,
  caller: Readonly<Record<string, string>>,
  requestSeq: number
): string | null
export function issueChatCallToken(
  sessionId: string,
  caller: Readonly<Record<string, string>>,
  requestSeq?: number
): string | null {
  if (requestSeq !== undefined) {
    if (chatCallRequestSeq.get(sessionId) !== requestSeq) {
      return null
    }
  } else {
    beginChatCallTokenRequest(sessionId)
  }
  endChatCallToken(sessionId)
  const token = randomBytes(32).toString('base64url')
  const key = hashToken(token)
  callers.set(key, { ...caller })
  chatCalls.set(sessionId, key)
  chatCallSessionOfKey.set(key, sessionId)
  return token
}

/** Binds an active chat-call token to the local PTY launched with it so host teardown retires it. */
export function bindChatCallTokenToPty(ptyId: string, token: string): boolean {
  const key = hashToken(token)
  if (!chatCallSessionOfKey.has(key)) {
    return false
  }
  chatCallKeyOfPty.set(ptyId, key)
  return true
}

/** Retires any chat-call token bound to `ptyId` when that PTY tears down on the host. */
export function endChatCallTokensForPty(ptyId: string): void {
  const key = chatCallKeyOfPty.get(ptyId)
  if (key === undefined) {
    return
  }
  chatCallKeyOfPty.delete(ptyId)
  const sessionId = chatCallSessionOfKey.get(key)
  chatCallSessionOfKey.delete(key)
  callers.delete(key)
  if (sessionId !== undefined && chatCalls.get(sessionId) === key) {
    chatCalls.delete(sessionId)
  }
}

/** The chat's call hung up: its token names no one from now on. A later call's token stays. */
export function endChatCallToken(sessionId: string, token?: string): void {
  const key = chatCalls.get(sessionId)
  if (key !== undefined && (token === undefined || key === hashToken(token))) {
    chatCalls.delete(sessionId)
    chatCallSessionOfKey.delete(key)
    callers.delete(key)
    for (const [ptyId, boundKey] of chatCallKeyOfPty) {
      if (boundKey === key) {
        chatCallKeyOfPty.delete(ptyId)
      }
    }
  }
}

/** The caller identity a token was issued for; null for a token this run never issued or ended. */
export function sharedToolProcessCaller(token: string): Readonly<Record<string, string>> | null {
  return callers.get(hashToken(token)) ?? null
}

/** One launched child's token, from spawn until its process exits (`end`). */
export class SharedToolProcessSession {
  private withdraw: Promise<(() => Promise<void>) | null> | null = null
  private ended = false
  /** The chat whose daemon start keeps this token with its agent. */
  private keptFor: string | null = null
  /** Handed to the spawn, but the chat's kept caller only once this launch's agent started. */
  private pendingKeep: { chatKey: string; kept: ToolRelayFrontCaller } | null = null

  private constructor(
    private readonly token: string,
    private readonly key: string,
    private readonly sealed: Readonly<Record<string, string>>,
    private readonly tools: Readonly<Record<string, string | null>>,
    private readonly publishSessionEnv: PublishSharedToolProcessSessionEnv,
    private readonly agentVersion: string | undefined
  ) {}

  /** A token for a launch whose tools run in a shared process; null for any other launch. */
  static forLaunch(
    spec: { sharedToolProcess?: { publishSessionEnv: PublishSharedToolProcessSessionEnv } },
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
      spec.sharedToolProcess.publishSessionEnv,
      agentVersion
    )
  }

  /**
   * The chat's kept caller, for its agent its daemon start kept running: the same token its tools
   * already hold. Null when none is kept for the chat.
   */
  static reattached(
    spec: { sharedToolProcess?: { publishSessionEnv: PublishSharedToolProcessSessionEnv } },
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
      spec.sharedToolProcess.publishSessionEnv,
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
    if (this.ended || !kept || !stageProviderRelayFrontCaller(launch, kept)) {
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
    this.forgetKept()
  }

  /** `opened` once its session's tools have their identity. A chat that fails to publish keeps no
   *  identity and refuses; a bot's session doesn't start, since without its token it would pass as
   *  the owner, past the bot's own limits. */
  async publishFor<T extends { link?: { handle: { nativeId: string } } }>(opened: T): Promise<T> {
    await this.publish(opened.link?.handle.nativeId)
    return opened
  }

  private async publish(providerSessionId: string | undefined): Promise<void> {
    if (this.ended || this.withdraw || providerSessionId === undefined) {
      return
    }
    const publish = this.publishSessionEnv
    const mustReach = this.sealed[BOT_TOOLS_TOKEN_ENV] !== undefined
    const published = publish({
      env: this.sealed,
      providerSessionId,
      values: this.tools,
      live: () => !this.ended,
      mustReach,
      ...(this.agentVersion ? { agentVersion: this.agentVersion } : {})
    })
    this.withdraw = published.catch((error: unknown) => {
      console.warn('[agent-session] Could not give a shared tool process its session', error)
      return null
    })
    await (mustReach ? published : this.withdraw)
  }

  end(): void {
    if (this.ended) {
      return
    }
    this.ended = true
    callers.delete(this.key)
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
