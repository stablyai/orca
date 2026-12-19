// A bot item ask's desktop banner: the item in its bot's panel, on whichever computer the bot lives.
import { useAppStore } from '@/store'
import { openBotItemNumber, runBotItemLinkOpen } from '@/components/bots/items/bot-item-open'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { botOfHomeWorkspace } from '../../../shared/bots/bot-homes'
import type { BotItemNoticeTarget } from '../../../shared/bots/bot-item-notice-target'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { refreshBotHost } from './bot-catalog'
import { readBotHostState, readHostBots } from './bot-catalog-snapshot'
import { botTarget } from './bot-hosts'
import { sayBotItemNotOpened } from './bot-link-open'

export function openBotItemNotice(target: BotItemNoticeTarget): Promise<void> {
  return runBotItemLinkOpen(['notice', target.itemUid], async (signal, openPage) => {
    const hostId: ExecutionHostId = target.executionHost ?? LOCAL_EXECUTION_HOST_ID
    await refreshBotHost(hostId)
    if (signal.aborted) {
      return
    }
    const bot = botOfHomeWorkspace(readHostBots(hostId), target.worktreeId)
    if (!bot) {
      sayBotItemNotOpened(readBotHostState(hostId) === 'live' ? 'missing' : 'unreachable', hostId)
      return
    }
    await useAppStore
      .getState()
      .fetchFolderWorkspaces({ runtimeEnvironmentId: runtimeTargetEnvironmentId(botTarget(bot)) })
    if (signal.aborted) {
      return
    }
    const outcome = await openBotItemNumber({ bot, group: false }, target.itemUid, openPage, {
      always: bot,
      signal
    })
    sayBotItemNotOpened(outcome, hostId)
  })
}
