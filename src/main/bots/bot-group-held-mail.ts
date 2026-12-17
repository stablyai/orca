import { setTimeout as sleep } from 'node:timers/promises'
import { botGroupRoomMembers, type BotGroup } from '../../shared/bots/bot-group'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { pendingBotWorkResume } from '../runtime/construction/bot-work-allowed'
import { isHostShuttingDown } from '../startup/quit/host-shutdown-state'
import {
  heldGroupMail,
  holdUnverifiedGroupMail,
  loadedBotGroups
} from './bot-group-runtime-registry'
import type { BotGroupRuntime } from './bot-group-runtime'
import { botGroupSessionMembershipCurrent } from './bot-group-session-access'
import { pausedBotChatHoldsMail } from './bot-paused-mail'

const rechecking = new WeakSet<OrchestrationDb>()

export function groupMailHeld(
  runtime: OrcaRuntimeService,
  sessionId: string,
  mailbox?: string
): boolean {
  if (botGroupSessionMembershipCurrent(runtime, sessionId)) {
    return pausedBotChatHoldsMail(runtime, sessionId)
  }
  const db = holdUnverifiedGroupMail(runtime, sessionId, mailbox)
  if (db && !rechecking.has(db)) {
    rechecking.add(db)
    void recheckHolds(runtime, db).finally(() => rechecking.delete(db))
  }
  return true
}

// Coalesce membership failures across mailboxes. A readable roster ends the retry.
async function recheckHolds(runtime: OrcaRuntimeService, db: OrchestrationDb): Promise<void> {
  for (const delay of [50, 250, 1_000, 5_000, 30_000]) {
    await sleep(delay, undefined, { ref: false })
    try {
      let resume = pendingBotWorkResume(runtime)
      while (resume && !isHostShuttingDown() && !db.isClosed) {
        await resume
        resume = pendingBotWorkResume(runtime)
      }
      if (
        isHostShuttingDown() ||
        db.isClosed ||
        runtime.getExistingOrchestrationDbForReceipts() !== db ||
        !heldGroupMail.get(db)?.size
      ) {
        return
      }
      const groups = loadedBotGroups(runtime)
      if (!groups || groups.db !== db) {
        continue
      }
      let failed = false
      for (const group of groups.store.list()) {
        releaseVerifiedGroupMail(groups, group, (error) => {
          failed = true
          console.warn('[bot-groups] could not release verified mail', error)
        })
      }
      if (!failed) {
        return
      }
    } catch (error) {
      console.warn('[bot-groups] could not recheck held mail', error)
    }
  }
}

export function releaseVerifiedGroupMail(
  groups: BotGroupRuntime,
  group: Pick<BotGroup, 'members' | 'threads'>,
  onFailure: (error: unknown) => void
): void {
  const held = heldGroupMail.get(groups.db)
  if (!held?.size || !groups.runtime.bots.enabled()) {
    return
  }
  for (const { sessionId, botId } of botGroupRoomMembers(group).flat()) {
    const handles = held.get(sessionId)
    if (!handles) {
      continue
    }
    try {
      const bot = groups.runtime.bots.list().find((bot) => bot.id === botId)
      if (bot && !bot.paused && !pausedBotChatHoldsMail(groups.runtime, sessionId)) {
        groups.runtime.redriveVerifiedGroupMail(sessionId, handles)
      }
      held.delete(sessionId)
    } catch (error) {
      onFailure(error)
    }
  }
}
