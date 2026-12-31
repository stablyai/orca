import { randomUUID } from 'node:crypto'
import type { ConnectorPluginRefusal } from '#shared/connector-bot-plugin-contract'
import { pluginAccountId } from '#shared/connectors/plugin-chat-accounts'
import { errorMessage } from '#shared/errors/error-message'
import type { ChatAppAccount } from './chat-app-account-store'
import { listedRefusal, type ChatAppRefusal } from './chat-app-line'
import { runningChatApp } from './chat-app-plugin-slot'

/** Signs in and out again, and saves nothing. Null when the chat app takes the login,
 *  with `listedAs` for this account. */
export async function checkChatAppLogin(
  { pluginKey, app, login }: Pick<ChatAppAccount, 'pluginKey' | 'app' | 'login'>,
  listedAs: string | undefined,
  clearPluginData: (pluginKey: string, account: string) => Promise<void>
): Promise<ConnectorPluginRefusal | null> {
  const plugin = runningChatApp(pluginKey, app)
  if (!plugin) {
    return { status: 'refused', reason: 'plugin-stopped' }
  }
  const account = randomUUID()
  // An object, as the listener fills it in later.
  const said: { no?: ChatAppRefusal } = {}
  try {
    const connection = await plugin.chat.connect({
      app,
      account,
      login,
      secretKeys: plugin.secretKeys(Object.keys(login)),
      listener: {
        received: async () => {
          throw new Error('this only checks the login')
        },
        moved: async () => undefined,
        grew: async () => undefined,
        pressed: async () => ({}),
        refused: () => undefined,
        status: ({ state, text }) => {
          if (state !== 'ok') {
            said.no ??= { ok: false, reason: state === 'disconnected' ? 'failed' : state, text }
          }
        },
        ended: () => undefined
      }
    })
    const { me, server } = connection
    await connection.close()
    if (listedAs !== undefined && listedAs !== pluginAccountId({ pluginKey, app, server, me })) {
      said.no ??= { ok: false, reason: 'other-bot' }
    }
  } catch (error) {
    const isOurs = error instanceof Error && 'code' in error && error.code === 'timeout'
    said.no ??= { ok: false, reason: 'failed', ...(isOurs ? {} : { text: errorMessage(error) }) }
  }
  await clearPluginData(pluginKey, account)
  return said.no ? listedRefusal(said.no) : null
}
