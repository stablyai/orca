import type { Prompt } from 'ssh2'
import type { SshConnectionStatus, SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import type { SshConnectAttempts } from '../connection/ssh-connect-attempts'
import type {
  SshConnectionCallbacks,
  SshCredentialKind
} from '../connection/ssh-connection-callbacks'
import type { UserAskpassRequest } from '../system-transport/user-askpass-helper'
import { isSshCredentialDeclined } from './ssh-credential-decline'
import {
  collectKeyboardInteractiveResponses,
  type KeyboardInteractiveSession
} from './ssh-keyboard-interactive'

const SSH_KEYBOARD_INTERACTIVE_MAX_PROMPTS = 8

/** The sign-in a connection holds in memory, handed to the connection that replaces it. */
export type SshCachedCredentials = { password: string | null; passphrase: string | null }

type SshSignInHost = {
  target: SshTarget
  attempts: Pick<SshConnectAttempts, 'isCurrent'>
  callbacks: () => SshConnectionCallbacks
}

/** What the user typed to sign in, whether the host accepted it, and the prompts still open. */
export class SshSignIn {
  private password: string | null
  private passphrase: string | null
  // Only a sign-in the host accepted may be handed on; a typed or re-asked one is unproven until then.
  private verified: boolean
  private openPrompts = 0
  private promptAbortController = new AbortController()
  private challengeCancelled = false
  private lastQuestionDeclined = false
  // A rejected cached password must reach the user on the next round.
  private challengeState: KeyboardInteractiveSession['state'] = {
    passwordAutoAnswered: false,
    unprovenNewPassword: null
  }

  constructor(
    private readonly host: SshSignInHost,
    credentials?: SshCachedCredentials
  ) {
    this.password = credentials?.password ?? null
    this.passphrase = credentials?.passphrase ?? null
    this.verified = credentials !== undefined
  }

  get cachedPassword(): string | null {
    return this.password
  }

  get cachedPassphrase(): string | null {
    return this.passphrase
  }

  // Cached credentials suppress redundant reconnect prompts.
  get hasCachedCredential(): boolean {
    return this.passphrase != null || this.password != null
  }

  get canPrompt(): boolean {
    return Boolean(this.host.callbacks().onCredentialRequest)
  }

  /** Identifies the connect attempt whose prompts are open. */
  get promptSignal(): AbortSignal {
    return this.promptAbortController.signal
  }

  get isChallengeCancelled(): boolean {
    return this.challengeCancelled
  }

  /** The newest question of this attempt was cancelled or timed out; an answer the host refused is not. */
  get isLastQuestionDeclined(): boolean {
    return this.lastQuestionDeclined && isSshCredentialDeclined(this.host.target.id)
  }

  cachePassword(value: string | null): void {
    this.password = value
    this.verified = false
  }

  cachePassphrase(value: string | null): void {
    this.passphrase = value
    this.verified = false
  }

  recordStatus(status: SshConnectionStatus): void {
    if (status === 'auth-failed' || status === 'connected') {
      this.verified = status === 'connected'
    }
  }

  /** The user is answering a prompt, Orca's or the agent's, or answered one this connection's own retry has yet to use. */
  isAwaitingCredential(status: SshConnectionStatus): boolean {
    if (this.openPrompts > 0) {
      return true
    }
    const retrying = status === 'connecting' || status === 'reconnecting'
    const answered = this.hasCachedCredential || this.challengeState.unprovenNewPassword !== null
    return retrying && !this.verified && answered
  }

  /** Counts an agent's signature as an open prompt; a newer attempt or Disconnect abandons it. */
  awaitAgentSignature(onAbandoned: () => void): () => void {
    const { signal } = this.promptAbortController
    this.openPrompts += 1
    signal.addEventListener('abort', onAbandoned, { once: true })
    return () => {
      this.openPrompts -= 1
      signal.removeEventListener('abort', onAbandoned)
    }
  }

  /** Null unless the host accepted it, so a wrong password is asked for again, not replayed. */
  getReusableCredentials(): SshCachedCredentials | null {
    if (!this.verified || !this.hasCachedCredential) {
      return null
    }
    return { password: this.password, passphrase: this.passphrase }
  }

  /** Closes the prompts of the attempt before; the new signal covers the next one. */
  restartPrompts(): AbortSignal {
    this.promptAbortController.abort()
    this.promptAbortController = new AbortController()
    return this.promptAbortController.signal
  }

  resetChallenge(): void {
    this.challengeCancelled = false
    this.lastQuestionDeclined = false
    this.challengeState = { passwordAutoAnswered: false, unprovenNewPassword: null }
  }

  /** The host refused the cached password, so a challenge must ask the user instead of replaying it. */
  markCachedPasswordRefused(): void {
    this.challengeState.passwordAutoAnswered = true
  }

  dropUnprovenPassword(): void {
    this.challengeState.unprovenNewPassword = null
  }

  /** The handshake that asked for a new password succeeded, so it is the login password now. */
  adoptUnprovenPassword(): void {
    const { unprovenNewPassword } = this.challengeState
    if (unprovenNewPassword) {
      this.password = unprovenNewPassword
    }
  }

  forget(): void {
    this.passphrase = null
    this.password = null
    this.dropUnprovenPassword()
    this.promptAbortController.abort()
  }

  /** Gate every credential rung by generation: stale verifier denials are deliberately unrecorded, so error shape cannot prevent orphan prompts. Undefined falls through to the original failure. */
  async requestCredential(
    kind: SshCredentialKind,
    detail: string,
    connectGeneration: number,
    echo?: boolean,
    abandoned?: AbortSignal,
    userAskpass?: UserAskpassRequest
  ): Promise<string | null | undefined> {
    if (!this.host.attempts.isCurrent(connectGeneration)) {
      return undefined
    }
    this.openPrompts += 1
    try {
      const answer = await this.host
        .callbacks()
        .onCredentialRequest?.(
          this.host.target.id,
          kind,
          detail,
          echo,
          this.promptSignal,
          abandoned,
          userAskpass
        )
      if (this.host.attempts.isCurrent(connectGeneration)) {
        this.lastQuestionDeclined = answer === null
      }
      return answer
    } finally {
      this.openPrompts -= 1
    }
  }

  async answerKeyboardInteractive(
    hostDetail: string,
    name: string,
    instructions: string,
    prompts: Prompt[],
    connectGeneration: number,
    onPromptStart: () => void
  ): Promise<string[] | null> {
    if (prompts.length === 0 || prompts.length > SSH_KEYBOARD_INTERACTIVE_MAX_PROMPTS) {
      return null
    }
    const heading = [name.trim(), instructions.trim()].filter(Boolean).join('\n')
    const isCurrent = (): boolean => this.host.attempts.isCurrent(connectGeneration)
    const responses = await collectKeyboardInteractiveResponses(
      {
        targetId: this.host.target.id,
        hostDetail,
        // Preserve a missing prompter as a capability gap, not a cancellation.
        requestCredential: this.canPrompt
          ? async (_targetId, kind, detail, echo) =>
              (await this.requestCredential(kind, detail, connectGeneration, echo)) ?? null
          : undefined,
        getCachedPassword: () => this.password,
        setCachedPassword: (value) => {
          if (isCurrent()) {
            this.cachePassword(value)
          }
        },
        markCachedPasswordRejected: () => {
          if (isCurrent()) {
            this.verified = false
          }
        },
        markCancelled: () => {
          // A stale prompt must not cancel the current attempt.
          if (isCurrent()) {
            this.challengeCancelled = true
          }
        },
        isCancelled: () => !isCurrent() || this.challengeCancelled,
        state: this.challengeState
      },
      heading,
      prompts,
      onPromptStart
    )
    if (!isCurrent()) {
      return null
    }
    if (responses) {
      // A cached password answers without a question; the host may still refuse it.
      this.lastQuestionDeclined = false
    }
    return responses
  }
}
