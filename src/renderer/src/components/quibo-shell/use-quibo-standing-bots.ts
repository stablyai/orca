import { useMemo, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { botErrorMessage } from '@/components/bots/bot-presentation'
import { useTranslate } from '@/i18n/use-translate'
import {
  openBotHomeTab,
  subscribeToBotCatalog,
  useBotHomeWorkspaces,
  useBots,
  useBotsEnabled
} from '@/lib/bot-catalog'
import {
  readBotHostIds,
  readBotHostListed,
  readBotHostListFailed,
  readBotHostState,
  readHasBot,
  readKnownNoBot,
  readUpdateNeededBotHosts
} from '@/lib/bot-catalog-snapshot'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../shared/bot-types'
import { isBotHome } from '../../../../shared/bots/bot-homes'
import { normalizeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'

const NO_GROUPS: never[] = []

/** Computers whose bots are not known: the read failed, or they are away or too old to answer. */
const readUnreadHosts = (): string =>
  [
    ...readBotHostIds().filter(
      (id) =>
        !readBotHostListed(id) && (readBotHostListFailed(id) || readBotHostState(id) !== 'live')
    ),
    ...readUpdateNeededBotHosts()
  ].join('\n')
const readKnownNone = (): boolean => readBotHostIds().length > 0 && readKnownNoBot()

export type QuiboStandingBot = {
  key: string
  bot: Bot
  /** Null while its folder is not loaded: nothing is known then about what it does. */
  home: FolderWorkspace | null
}

/** Orca's bots on every computer, and whether that list is complete. */
export function useQuiboStandingBots(onOpened: () => void): {
  enabled: boolean
  bots: readonly QuiboStandingBot[]
  knownNone: boolean
  pending: boolean
  /** Names of the computers whose bots could not be read. */
  unreadNames: readonly string[]
  open: (bot: Bot) => void
} {
  const t = useTranslate()
  const enabled = useBotsEnabled()
  const catalog = useBots(enabled)
  const homes = useBotHomeWorkspaces(catalog, NO_GROUPS)
  const knownNone = useSyncExternalStore(subscribeToBotCatalog, readKnownNone)
  const pending = useSyncExternalStore(subscribeToBotCatalog, readHasBot) === null
  const unread = useSyncExternalStore(subscribeToBotCatalog, readUnreadHosts)
  const bots = useMemo(
    () =>
      catalog.map((bot) => ({
        key: `${bot.hostId}:${bot.id}`,
        bot,
        home: homes.find((folder) => isBotHome(folder, bot)) ?? null
      })),
    [catalog, homes]
  )
  return {
    enabled,
    bots,
    knownNone,
    pending,
    unreadNames: unread
      .split('\n')
      .flatMap((id) => normalizeExecutionHostId(id) ?? [])
      .map((id) => selectExecutionHostDisplayLabel(useAppStore.getState(), id, { t })),
    open: (bot) => {
      void openBotHomeTab(bot)
        .then((opened) => opened && onOpened())
        .catch((error: unknown) => toast.error(botErrorMessage(error)))
    }
  }
}
