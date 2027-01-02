import { setTimeout as sleep } from 'node:timers/promises'
import { botGroupRoomMembers, type BotGroup } from '#shared/bots/groups/bot-group'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { pendingBotWorkResume } from '../../runtime/construction/bot-work-allowed'
import { isHostShuttingDown } from '../../host/host-shutdown-state'
import {
  heldGroupMail,
  holdUnverifiedGroupMail,
  loadedBotGroups
} from './bot-group-runtime-registry'
import type { BotGroupRuntime } from './bot-group-runtime'
import { isGroupStorageBusy } from './bot-group-write-retry'
import { botGroupSessionMembershipCurrent } from './bot-group-session-access'
import { pausedBotOfChat } from '../chats/bot-paused-mail'

const rechecking = new WeakSet<OrchestrationDb>()

export function groupMailHeld(
  runtime: OrcaRuntimeService,
  sessionId: string,
  mailbox?: string
): boolean {
  if (loadedBotGroups(runtime)?.deletingSessionIds.has(sessionId)) {
    holdGroupMailForRecheck(runtime, sessionId, mailbox)
    return true
  }
  try {
    if (botGroupSessionMembershipCurrent(runtime, sessionId)) {
      return pausedBotOfChat(runtime, sessionId) !== null
    }
  } catch (error) {
    if (!isGroupStorageBusy(error)) {
      throw error
    }
  }
  holdGroupMailForRecheck(runtime, sessionId, mailbox)
  return true
}

export function holdGroupMailForRecheck(
  runtime: OrcaRuntimeService,
  sessionId: string,
  mailbox?: string
): void {
  const db = holdUnverifiedGroupMail(runtime, sessionId, mailbox)
  if (db && !rechecking.has(db)) {
    rechecking.add(db)
    void recheckHolds(runtime, db)
  }
}

// Coalesce membership failures across mailboxes, including a reoffer that meets another lock.
async function recheckHolds(runtime: OrcaRuntimeService, db: OrchestrationDb): Promise<void> {
  for (let delay = 50; heldGroupMail.get(db)?.size; delay = Math.min(delay * 5, 30_000)) {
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
        runtime.parts.orchestration.getExistingOrchestrationDbForReceipts() !== db ||
        !heldGroupMail.get(db)?.size
      ) {
        break
      }
      const groups = loadedBotGroups(runtime)
      if (!groups || groups.db !== db) {
        continue
      }
      if (!groups.runtime.parts.bots.records.enabled()) {
        break
      }
      for (const group of groups.store.list()) {
        releaseVerifiedGroupMail(groups, group, (error) =>
          console.warn('[bot-groups] could not release verified mail', error)
        )
      }
      const held = heldGroupMail.get(db)
      if (held?.size) {
        const knownMembers = new Set<string>()
        for (const group of groups.store.list({ strict: true })) {
          for (const member of botGroupRoomMembers(group).flat()) {
            knownMembers.add(member.sessionId)
          }
        }
        for (const group of groups.store.legacy()) {
          for (const member of botGroupRoomMembers(group).flat()) {
            knownMembers.add(member.sessionId)
          }
        }
        for (const sessionId of held.keys()) {
          if (!knownMembers.has(sessionId)) {
            held.delete(sessionId)
          }
        }
      }
    } catch (error) {
      console.warn('[bot-groups] could not recheck held mail', error)
    }
  }
  rechecking.delete(db)
}

export function releaseVerifiedGroupMail(
  groups: BotGroupRuntime,
  group: Pick<BotGroup, 'members' | 'threads'>,
  onFailure: (error: unknown) => void
): void {
  const held = heldGroupMail.get(groups.db)
  if (!held?.size || !groups.runtime.parts.bots.records.enabled()) {
    return
  }
  for (const { sessionId, botId } of botGroupRoomMembers(group).flat()) {
    const handles = held.get(sessionId)
    if (!handles) {
      continue
    }
    try {
      const bot = groups.runtime.parts.bots.records.list().find((bot) => bot.id === botId)
      held.delete(sessionId)
      if (bot && !pausedBotOfChat(groups.runtime, sessionId)) {
        groups.runtime.parts.bots.redriveVerifiedGroupMail(sessionId, handles)
      }
    } catch (error) {
      held.set(sessionId, new Set([...handles, ...(held.get(sessionId) ?? [])]))
      onFailure(error)
    }
  }
}
