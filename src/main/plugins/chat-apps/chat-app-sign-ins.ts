import { randomUUID } from 'node:crypto'
import type {
  ConnectorPluginRefusal,
  ConnectorPluginSignIn
} from '#shared/connector-bot-plugin-contract'
import { errorMessage } from '#shared/errors/error-message'
import type { ChatLogin } from '#shared/plugins/workers/plugin-chat-protocol'
import type {
  ChatSignedIn,
  ChatSignInStep
} from '#shared/plugins/workers/plugin-chat-sign-in-protocol'
import { runningChatApp } from './chat-app-plugin-slot'

/** What the window sent to connect. */
export type ChatAppSignInInput = {
  botId: string
  pluginKey: string
  app: string
  login: ChatLogin
  /** Of the account that gets a new login. */
  accountId?: string
}

type Open<Input> = {
  input: Input
  over: AbortController
  step?: ChatSignInStep
  ask?: { id: string; fields: NonNullable<ConnectorPluginSignIn['ask']>['fields'] } & {
    answer: (typed: ChatLogin) => void
  }
  end?: ChatSignedIn | ConnectorPluginRefusal
}

/** What a sign-in came to: `input` has the login of the plugin. */
export type ChatAppSignedIn<Input> = { status: 'signed-in'; input: Input } & Pick<
  ChatSignedIn,
  'owner'
>

/** The sign-ins that a window waits for. Nothing of one is saved before its account is connected. */
export class ChatAppSignIns<Input extends ChatAppSignInInput = ChatAppSignInInput> {
  private readonly open = new Map<string, Open<Input>>()

  /** Null when the plugin takes the fields as the login. */
  begin(input: Input, name: string, before?: ChatLogin): ConnectorPluginSignIn | null {
    const { pluginKey, app, login: fields } = input
    const plugin = runningChatApp(pluginKey, app)
    if (!plugin?.chat.signIns.includes(app)) {
      return null
    }
    for (const [id, { input: other }] of this.open) {
      // A window that was closed without a word.
      if (other.botId === input.botId && other.pluginKey === pluginKey && other.app === app) {
        this.stop(input.botId, id)
      }
    }
    const id = randomUUID()
    const entry: Open<Input> = { input, over: new AbortController() }
    this.open.set(id, entry)
    const secretsOf = (login: ChatLogin = {}) =>
      plugin.secretKeys(Object.keys(login)).map((key) => login[key]!)
    void plugin.chat
      .signIn({
        app,
        name,
        fields,
        before,
        secrets: [...secretsOf(fields), ...secretsOf(before)],
        signal: entry.over.signal,
        show: (step) => (entry.step = step),
        ask: (asked) =>
          new Promise((answer) => (entry.ask = { id: randomUUID(), fields: asked, answer }))
      })
      .then((signedIn) => (entry.end = signedIn))
      .catch((error: unknown) => {
        const code = error instanceof Error && 'code' in error ? error.code : null
        // Orca's own words are not the plugin's.
        const said =
          code === 'timeout' || code === 'unavailable' ? {} : { message: errorMessage(error) }
        const reason = code === 'unavailable' ? 'plugin-stopped' : 'failed'
        entry.end = { status: 'refused', reason, ...said }
      })
    return { status: 'signing-in', signIn: id }
  }

  /** How far it is. What it came to is told once: whoever reads it connects the account. */
  read(
    botId: string,
    id: string,
    answer?: { ask: string; typed: ChatLogin }
  ): ConnectorPluginSignIn | ConnectorPluginRefusal | ChatAppSignedIn<Input> {
    const entry = this.open.get(id)
    if (!entry || entry.input.botId !== botId) {
      return { status: 'refused', reason: 'gone' }
    }
    const { end, input } = entry
    if (end) {
      this.open.delete(id)
      return 'status' in end
        ? end
        : { status: 'signed-in', input: { ...input, login: end.login }, owner: end.owner }
    }
    if (answer && answer.ask === entry.ask?.id) {
      const { fields, answer: tell } = entry.ask
      entry.ask = undefined
      tell(Object.fromEntries(fields.map(({ key }) => [key, answer.typed[key] ?? ''])))
    }
    const { step, ask } = entry
    const { until, ...shown } = step ?? {}
    return {
      status: 'signing-in',
      signIn: id,
      ...(step
        ? {
            step: {
              ...shown,
              ...(until === undefined ? {} : { leftMs: Math.max(0, until - Date.now()) })
            }
          }
        : {}),
      ...(ask ? { ask: { id: ask.id, fields: ask.fields } } : {})
    }
  }

  stop(botId: string, id: string): void {
    const entry = this.open.get(id)
    if (entry?.input.botId === botId) {
      this.open.delete(id)
      entry.over.abort()
    }
  }

  close(): void {
    this.open.forEach(({ over }) => over.abort())
    this.open.clear()
  }
}
