import { rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { ConnectorPluginRefusal } from '#shared/connector-bot-plugin-contract'
import { PLUGIN_CHAT_APPS_ENABLED } from '#shared/plugins/contributions/plugin-chat-app-contribution'
import {
  installLocalConnectorHost,
  type InstalledLocalConnectorHost
} from '../../connector-cloud/local-connector-host-lifecycle'
import type { OwnerPlaceTarget } from '../../local-connectors/admission'
import { registerLocalChatActions } from '../../local-connectors/chat-actions'
import { onPluginRemoving } from '../installation/plugin-removal-events'
import {
  ChatAppAccountStore,
  chatAppAccountsPath,
  type ChatAppAccount
} from './chat-app-account-store'
import { onChatAppPluginsChanged } from './chat-app-plugin-slot'
import { ChatAppSignIns, type ChatAppSignInInput } from './chat-app-sign-ins'
import type { ChatAppActions } from './chat-app-actions'
import type { ChatAppInboxDeps } from './chat-app-inbox'
import type { ChatAppOutbox, ChatAppOutboxDeps } from './chat-app-outbox'
import type {
  ChatAppConnectionKeeper,
  ChatAppConnectionKeeperDeps
} from './chat-app-connection-keeper'

/** `replaceUnreadable`: the owner gives up the saved logins that nobody can open any more. */
export type ChatAppConnectInput = ChatAppSignInInput & { replaceUnreadable?: true }

export type InstalledChatAppHost = InstalledLocalConnectorHost<ChatAppConnectionKeeper> & {
  /** Rejects when it could not be written down that the bot's accounts go; then they stay. */
  forgetBot: (botId: string) => Promise<void>
  leaveBot: (botId: string) => void
  /** What speaks against a login, or null; for while the saved ones cannot be read. */
  checkLogin: (
    input: Pick<ChatAppAccount, 'pluginKey' | 'app' | 'login'>,
    listedAs?: string
  ) => Promise<ConnectorPluginRefusal | null>
  signIns: ChatAppSignIns
  /** Something waits in the shared outbox. */
  repliesFilled: () => void
  filesTo: ChatAppOutbox['filesTo']
  /** Where a post to the owner of a bot goes; null when none of its chat apps lets it write first. */
  ownerPlace: (botId: string, opens?: boolean) => Promise<OwnerPlaceTarget | null>
}

/** Loads the keeper only once an account is saved or being connected, as Telegram and Lark do. */
export function installChatAppHost(options: {
  userDataPath: string
  deps: Pick<
    ChatAppConnectionKeeperDeps,
    'botExists' | 'botBeingDeleted' | 'listAccounts' | 'onStateChanged'
  > &
    Omit<ChatAppInboxDeps, 'state' | 'outbox' | 'questions' | 'working' | 'press' | 'filesFolder'> &
    Pick<ChatAppOutboxDeps, 'tellOwner'>
}): InstalledChatAppHost {
  const { userDataPath, deps } = options
  const credentialFilePath = () => chatAppAccountsPath(userDataPath)
  let running: ChatAppConnectionKeeper | null = null
  let posts: ChatAppOutbox | null = null
  let actions: ChatAppActions | null = null
  const clearPluginData = async (pluginKey: string, account: string): Promise<void> => {
    const [{ PluginKvStore }, { getPluginsDataDir }] = await Promise.all([
      import('../storage/plugin-storage-store'),
      import('../discovery/plugin-discovery')
    ])
    const folder = getPluginsDataDir(userDataPath)
    new PluginKvStore(folder, pluginKey, 'storage.json').deleteWithPrefix(account)
  }
  const installed = installLocalConnectorHost<ChatAppConnectionKeeper>({
    tag: 'chat-apps',
    isEnabled: () => PLUGIN_CHAT_APPS_ENABLED,
    hasConfiguredRecords: () => false,
    credentialFilePath,
    createService: async () => {
      // The plugin system stays out of the connectors' own start.
      const [
        { ChatAppActions },
        { ChatAppConnectionKeeper },
        { ChatAppInbox },
        { ChatAppOutbox },
        { ChatAppPresses },
        { ChatAppQuestions },
        { ChatAppStateStore, chatAppStatePath },
        { ChatAppWorkingPosts }
      ] = await Promise.all([
        import('./chat-app-actions'),
        import('./chat-app-connection-keeper'),
        import('./chat-app-inbox'),
        import('./chat-app-outbox'),
        import('./chat-app-presses'),
        import('./chat-app-questions'),
        import('./chat-app-state-store'),
        import('./chat-app-working-posts')
      ])
      const statePath = chatAppStatePath(userDataPath)
      const state = new ChatAppStateStore(statePath)
      const filesFolder = join(dirname(statePath), 'incoming')
      // What a crash left behind.
      await rm(filesFolder, { recursive: true, force: true }).catch(() => undefined)
      const outbox = new ChatAppOutbox({
        ...deps,
        state,
        drained: (account) => working.clean(account)
      })
      posts = outbox
      actions = new ChatAppActions({
        state,
        outbox,
        bot: deps.bot,
        comesBack: (account) => running?.staysOn(account) ?? false
      })
      const working = new ChatAppWorkingPosts({ ...deps, state, outbox })
      const questions = new ChatAppQuestions({ ...deps, state, outbox, working })
      const presses = new ChatAppPresses({ ...deps, state, outbox, questions, working })
      const press = presses.pressed.bind(presses)
      return new ChatAppConnectionKeeper({
        ...deps,
        store: new ChatAppAccountStore(credentialFilePath()),
        inbox: new ChatAppInbox({ ...deps, state, outbox, questions, working, press, filesFolder }),
        outbox,
        presses,
        clearPluginData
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
  // Open pages ask again when a plugin brings, changes or takes a chat app.
  const stopWatching = onChatAppPluginsChanged(() => deps.onStateChanged?.())
  const signIns = new ChatAppSignIns()
  const startedActions = async (): Promise<ChatAppActions | null> =>
    (await installed.startIfConfigured()) ? actions : null
  const unregisterActions = PLUGIN_CHAT_APPS_ENABLED
    ? registerLocalChatActions({
        source: 'plugin',
        // `orca bot connectors` lists them by the names of their apps.
        places: async () => [],
        capabilities: async () => null,
        resultPlace: async () => {
          throw new Error('Results go to no chat app of a plugin yet.')
        },
        resultPlaces: async () => ({ places: [], state: 'complete' }),
        act: async (input, context) =>
          (await (await startedActions())?.act(input, context)) ?? {
            ok: false,
            refusal: 'not_connected',
            message: 'No chat app of a plugin is connected on this computer. Nothing sent.'
          }
      })
    : () => undefined
  return {
    ...installed,
    forgetBot: (botId) => forget((keeper) => keeper.forgetBot(botId)),
    leaveBot: (botId) => running?.leaveBot(botId),
    checkLogin: async (input, listedAs) =>
      (await import('./chat-app-login-check')).checkChatAppLogin(input, listedAs, clearPluginData),
    signIns,
    repliesFilled: () => running?.repliesFilled(),
    filesTo: (externalId) => posts?.filesTo(externalId) ?? null,
    ownerPlace: async (botId, opens = false) => {
      const bot = deps.bot(botId)
      return (bot && (await (await startedActions())?.ownerPlace(bot, opens))) ?? null
    },
    stop: () => {
      stopRemoving()
      stopWatching()
      signIns.close()
      unregisterActions()
      installed.stop()
    }
  }
}
