import { join } from 'node:path'
import { PLUGIN_CHAT_APPS_ENABLED } from '#shared/plugins/contributions/plugin-chat-app-contribution'
import {
  installLocalConnectorHost,
  type InstalledLocalConnectorHost
} from '../../connector-cloud/local-connector-host-lifecycle'
import { ChatAppAccountStore, chatAppAccountsPath } from './chat-app-account-store'
import type {
  ChatAppConnectionKeeper,
  ChatAppConnectionKeeperDeps
} from './chat-app-connection-keeper'

export type InstalledChatAppHost = InstalledLocalConnectorHost<ChatAppConnectionKeeper>

/** Loads the keeper only once an account is saved or being connected, as Telegram and Lark do. */
export function installChatAppHost(options: {
  userDataPath: string
  deps: Pick<ChatAppConnectionKeeperDeps, 'botExists' | 'received' | 'onStateChanged'>
}): InstalledChatAppHost {
  const { userDataPath, deps } = options
  const credentialFilePath = () => chatAppAccountsPath(userDataPath)
  return installLocalConnectorHost<ChatAppConnectionKeeper>({
    tag: 'chat-apps',
    isEnabled: () => PLUGIN_CHAT_APPS_ENABLED,
    hasConfiguredRecords: () => false,
    credentialFilePath,
    createService: async () => {
      // The plugin system stays out of the connectors' own start.
      const [
        { ChatAppConnectionKeeper },
        { ChatAppRemovals },
        { PluginKvStore },
        { getPluginsDataDir }
      ] = await Promise.all([
        import('./chat-app-connection-keeper'),
        import('./chat-app-removals'),
        import('../storage/plugin-storage-store'),
        import('../discovery/plugin-discovery')
      ])
      return new ChatAppConnectionKeeper({
        ...deps,
        store: new ChatAppAccountStore(credentialFilePath()),
        // Not beside the logins: the plugins' data, and so what is left to delete, is this folder's.
        removals: new ChatAppRemovals(join(userDataPath, 'chat-app-removals')),
        clearPluginData: (pluginKey, account) =>
          new PluginKvStore(
            getPluginsDataDir(userDataPath),
            pluginKey,
            'storage.json'
          ).deleteWithPrefix(account)
      })
    },
    onInstance: () => undefined,
    onStateChanged: deps.onStateChanged
  })
}
