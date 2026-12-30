import { randomUUID } from 'node:crypto'
import type {
  ConnectorPluginClaim,
  ConnectorPluginRefusal,
  ConnectorPluginSignIn
} from '#shared/connector-bot-plugin-contract'
import { errorMessage } from '#shared/errors/error-message'
import type { ChatLogin } from '#shared/plugins/workers/plugin-chat-protocol'
import {
  CHAT_SIGN_IN_TIMEOUT_MS,
  type ChatSignedIn,
  type ChatSignInStep
} from '#shared/plugins/workers/plugin-chat-sign-in-protocol'
import { runningChatApp } from './chat-app-plugin-slot'

/** After the time for the person there is a little for connecting. */
const MOST_MS = CHAT_SIGN_IN_TIMEOUT_MS + 60_000

/** What the window sent to connect. */
export type ChatAppSignInInput = {
  botId: string
  pluginKey: string
  app: string
  login: ChatLogin
  /** Of the account that gets a new login. */
  accountId?: string
}
/** `by`: whose window it is; nobody else can read, answer or stop it. */
export type ChatAppSignInRef = { botId: string; by: string; signIn: string }
type Outcome = ConnectorPluginClaim | ConnectorPluginRefusal

type Attempt = Omit<ChatAppSignInRef, 'signIn'> & {
  /** What it connects: there is one attempt for it at a time. */
  target: string
  over: AbortController
  clock?: ReturnType<typeof setTimeout>
  step?: ChatSignInStep
  ask?: { id: string; fields: NonNullable<ConnectorPluginSignIn['ask']>['fields'] } & {
    answer: (typed: ChatLogin) => void
    drop: (why: Error) => void
  }
  end?: Outcome
  /** Tells it that its window is still there. */
  heard: () => void
  /** The window heard how it ended, and takes care of the account. */
  isTold?: true
  /** Removes an account that this made. */
  undo: (end: Outcome) => void
}

/** The sign-ins under way, each from the first code to the connected account. Only the attempt itself
 *  ever has the login; what it leaves here is how it ended. */
export class ChatAppSignIns {
  private readonly open = new Map<string, Attempt>()

  /** Null when the plugin takes the fields as the login. `finish` connects the account, and saves
   *  nothing once its signal fired. `undo` removes a new one that nobody waits for any more. */
  begin(
    input: ChatAppSignInInput,
    { by, name, before }: { by: string; name: string; before?: ChatLogin },
    finish: (signedIn: ChatSignedIn, signal: AbortSignal) => Promise<Outcome>,
    undo: (accountId: string) => void
  ): ConnectorPluginSignIn | null {
    const { botId, pluginKey, app, accountId, login: fields } = input
    const plugin = runningChatApp(pluginKey, app)
    if (!plugin?.chat.signIns.includes(app)) {
      return null
    }
    const target = JSON.stringify([botId, pluginKey, app, accountId])
    // A window that was closed without a word.
    this.open.forEach((old, id) => old.target === target && this.drop(id, old))
    this.leaveAlone(botId, accountId)
    const signIn = randomUUID()
    const attempt: Attempt = {
      botId,
      by,
      target,
      over: new AbortController(),
      heard: () => undefined,
      undo: (end) => {
        if (accountId === undefined && end.status !== 'refused') {
          undo(end.accountId)
        }
      }
    }
    this.open.set(signIn, attempt)
    // Nothing of it stays for longer.
    attempt.clock = setTimeout(() => this.drop(signIn, attempt), MOST_MS)
    attempt.clock.unref?.()
    const { signal } = attempt.over
    const isOver = new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
    const secretsOf = (login: ChatLogin = {}) =>
      plugin.secretKeys(Object.keys(login)).map((key) => login[key]!)
    const run = async (): Promise<Outcome> => {
      try {
        const signedIn = await plugin.chat.signIn({
          app,
          name,
          fields,
          before,
          secrets: [...secretsOf(fields), ...secretsOf(before)],
          signal,
          show: (step) => (attempt.step = step),
          ask: (asked) => this.ask(attempt, asked)
        })
        // Not for a window that went away without a word.
        await Promise.race([new Promise<void>((resolve) => (attempt.heard = resolve)), isOver])
        signal.throwIfAborted()
        return await finish(signedIn, signal)
      } catch (error) {
        const code = error instanceof Error && 'code' in error ? error.code : null
        // Orca's own words are not the plugin's.
        const said =
          code === 'timeout' || code === 'unavailable' ? {} : { message: errorMessage(error) }
        const reason = code === 'unavailable' ? 'plugin-stopped' : 'failed'
        return { status: 'refused', reason, ...said }
      }
    }
    void run().then((end) => {
      attempt.end = end
      attempt.step = undefined
      attempt.ask?.drop(new Error('the sign-in is over'))
      if (signal.aborted && !attempt.isTold) {
        attempt.undo(end)
      }
    })
    return { status: 'signing-in', signIn }
  }

  /** How far it is, and in the end what it came to. */
  read(ref: ChatAppSignInRef, answer?: { ask: string; typed: ChatLogin }) {
    const attempt = this.of(ref)
    if (!attempt) {
      return { status: 'refused', reason: 'gone' } as const
    }
    if (attempt.end) {
      attempt.isTold = true
      return attempt.end
    }
    if (answer && answer.ask === attempt.ask?.id) {
      const { fields, answer: tell } = attempt.ask
      attempt.ask = undefined
      tell(Object.fromEntries(fields.map(({ key }) => [key, answer.typed[key] ?? ''])))
    }
    attempt.heard()
    const { step, ask } = attempt
    const { until, ...shown } = step ?? {}
    return {
      status: 'signing-in',
      signIn: ref.signIn,
      ...(step
        ? {
            step: {
              ...shown,
              ...(until === undefined ? {} : { leftMs: Math.max(0, until - Date.now()) })
            }
          }
        : {}),
      ...(ask ? { ask: { id: ask.id, fields: ask.fields } } : {})
    } as const
  }

  stop(ref: ChatAppSignInRef): void {
    const attempt = this.of(ref)
    if (attempt) {
      this.drop(ref.signIn, attempt)
    }
  }

  close(): void {
    this.open.forEach((attempt, id) => {
      attempt.isTold = true
      this.drop(id, attempt)
    })
  }

  private of({ signIn, botId, by }: ChatAppSignInRef): Attempt | undefined {
    const attempt = this.open.get(signIn)
    return attempt?.botId === botId && attempt.by === by ? attempt : undefined
  }

  /** A new question takes the place of the one before. */
  private ask(attempt: Attempt, fields: NonNullable<Attempt['ask']>['fields']): Promise<ChatLogin> {
    attempt.ask?.drop(new Error('another question took its place'))
    return new Promise((answer, drop) => (attempt.ask = { id: randomUUID(), fields, answer, drop }))
  }

  /** Somebody signs in again to an account that an unread attempt made: it is in use. */
  private leaveAlone(botId: string, accountId: string | undefined): void {
    this.open.forEach((old) => {
      const made = old.end?.status === 'refused' ? undefined : old.end?.accountId
      if (made && made === accountId && old.botId === botId) {
        old.isTold = true
      }
    })
  }

  private drop(id: string, attempt: Attempt): void {
    this.open.delete(id)
    clearTimeout(attempt.clock)
    attempt.over.abort()
    attempt.ask?.drop(new Error('the sign-in is over'))
    attempt.step = undefined
    if (attempt.end && !attempt.isTold) {
      attempt.undo(attempt.end)
    }
  }
}
