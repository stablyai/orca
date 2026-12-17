import { botWorkAllowed } from '../runtime/construction/bot-work-allowed'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { BotGroupRuntime } from './bot-group-runtime'
import { loadedBotGroups } from './bot-group-runtime-registry'
import { migrateBotGroupHomes } from './bot-group-home-migration'
import { settleStoredRoomMail } from './bot-group-remote-answers'
import { nameBotGroupMemberChats } from './bot-group-member-chat-names'

const failedStarts = new WeakMap<OrchestrationDb, () => void>()

export function retryBotGroupRecovery(groups: BotGroupRuntime): void {
  const retry = failedStarts.get(groups.db)
  if (retry) {
    failedStarts.delete(groups.db)
    retry()
  }
}

export function startBotGroupsSoon(runtime: OrcaRuntimeService, owns: () => boolean): void {
  const start = () => {
    setTimeout(recover, 0).unref?.()
  }
  const allowed = botWorkAllowed(runtime, start)
  const isCurrent = () => owns() && allowed()
  const warn = (error: unknown) => console.warn('[bot-groups] start was cut short', error)
  function recover(): void {
    try {
      if (!isCurrent()) {
        return
      }
      const db = runtime.getOrchestrationDb()
      failedStarts.delete(db)
      const groups = loadedBotGroups(runtime)
      if (!groups) {
        failedStarts.set(db, start)
        return
      }
      settleStoredRoomMail(groups)
      void import('./bot-group-latest')
        .then(({ resumeBotGroupReplies }) =>
          isCurrent() ? resumeBotGroupReplies(groups, isCurrent) : undefined
        )
        .catch(warn)
      void migrateBotGroupHomes(groups, isCurrent)
        .catch(warn)
        .then(() => groups.resumePending(isCurrent))
        .catch(warn)
        .then(() =>
          isCurrent()
            ? nameBotGroupMemberChats(groups, undefined, { kept: true, isCurrent })
            : undefined
        )
        .catch(warn)
    } catch (error) {
      warn(error)
    }
  }
  start()
}
