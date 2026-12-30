import { PLUGIN_CHAT_APPS_ENABLED } from '#shared/plugins/contributions/plugin-chat-app-contribution'
import {
  installLocalConnectorHost,
  type InstalledLocalConnectorHost
} from '../../connector-cloud/local-connector-host-lifecycle'
import { onPluginRemoving } from '../installation/plugin-removal-events'
import { ChatAppAccountStore, chatAppAccountsPath } from './chat-app-account-store'
import type { ChatAppInboxDeps } from './chat-app-inbox'
import type { ChatAppOutboxDeps } from './chat-app-outbox'
import type {
  ChatAppConnectionKeeper,
  ChatAppConnectionKeeperDeps
} from './chat-app-connection-keeper'

export type InstalledChatAppHost = InstalledLocalConnectorHost<ChatAppConnectionKeeper> & {
  /** Rejects when it could not be written down that the bot's accounts go; then they stay. */
  forgetBot: (botId: string) => Promise<void>
  /** The same for one account, by its id in the bot's record. */
  disconnect: (botId: string, id: string) => Promise<void>
  /** Who wrote to the bot there, the last one first. */
  people: ChatAppConnectionKeeper['people']
  /** Something waits in the shared outbox. */
  repliesFilled: () => void
}

/** Loads the keeper only once an account is saved or being connected, as Telegram and Lark do. */
export function installChatAppHost(options: {
  userDataPath: string
  deps: Pick<
    ChatAppConnectionKeeperDeps,
    'botExists' | 'botBeingDeleted' | 'listAccounts' | 'onStateChanged'
  > &
    Omit<ChatAppInboxDeps, 'state' | 'outbox' | 'questions'> &
    Pick<ChatAppOutboxDeps, 'tellOwner'>
}): InstalledChatAppHost {
  const { userDataPath, deps } = options
  const credentialFilePath = () => chatAppAccountsPath(userDataPath)
  let running: ChatAppConnectionKeeper | null = null
  const installed = installLocalConnectorHost<ChatAppConnectionKeeper>({
    tag: 'chat-apps',
    isEnabled: () => PLUGIN_CHAT_APPS_ENABLED,
    hasConfiguredRecords: () => false,
    credentialFilePath,
    createService: async () => {
      // The plugin system stays out of the connectors' own start.
      const [
        { ChatAppConnectionKeeper },
        { ChatAppInbox },
        { ChatAppOutbox },
        { ChatAppQuestions },
        { ChatAppStateStore, chatAppStatePath },
        { PluginKvStore },
        { getPluginsDataDir }
      ] = await Promise.all([
        import('./chat-app-connection-keeper'),
        import('./chat-app-inbox'),
        import('./chat-app-outbox'),
        import('./chat-app-questions'),
        import('./chat-app-state-store'),
        import('../storage/plugin-storage-store'),
        import('../discovery/plugin-discovery')
      ])
      const state = new ChatAppStateStore(chatAppStatePath(userDataPath))
      const outbox = new ChatAppOutbox({ ...deps, state })
      const questions = new ChatAppQuestions({ ...deps, outbox })
      return new ChatAppConnectionKeeper({
        ...deps,
        store: new ChatAppAccountStore(credentialFilePath()),
        inbox: new ChatAppInbox({ ...deps, state, outbox, questions }),
        outbox,
        clearPluginData: (pluginKey, account) =>
          new PluginKvStore(
            getPluginsDataDir(userDataPath),
            pluginKey,
            'storage.json'
          ).deleteWithPrefix(account)
      })
    },
    onInstance: (keeper) => (running = keeper),
    onStateChanged: deps.onStateChanged
  })
  const forget = async (write: (keeper: ChatAppConnectionKeeper) => Promise<void>) => {
    try {
      const started = await installed.ensureStarted({ ifConfigured: true })
      if (started.status === 'failed') {
        throw new Error(started.reason)
      }
      if (started.status === 'ready') {
        await write(started.host)
      }
    } catch (error) {
      console.warn('[chat-apps] could not remove accounts', error)
      throw new Error('The logins of connected chat apps could not be deleted. Try again.', {
        cause: error
      })
    }
  }
  const stopRemoving = onPluginRemoving((pluginKey) =>
    forget((keeper) => keeper.forgetPlugin(pluginKey))
  )
  return {
    ...installed,
    forgetBot: (botId) => forget((keeper) => keeper.forgetBot(botId)),
    disconnect: (botId, id) => forget((keeper) => keeper.disconnectListed(botId, id)),
    repliesFilled: () => running?.repliesFilled(),
    people: async (botId, id) => {
      const started = await installed.ensureStarted({ ifConfigured: true })
      return started.status === 'ready' ? started.host.people(botId, id) : []
    },
    stop: () => {
      stopRemoving()
      installed.stop()
    }
  }
}
