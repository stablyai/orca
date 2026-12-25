import { isBotGroupMemberSession } from '../../../shared/bots/bot-group'
import {
  holdUnverifiedGroupMail,
  loadedBotGroups,
  loadGroupMember
} from '../../bots/groups/bot-group-runtime-registry'
import { QueuedMessageAdmissionUnavailableError } from '../../native-chat/agent-session-journal/queued-messages/queued-message-consume-error'
import { isHostShuttingDown } from '../../startup/quit/host-shutdown-state'
import type {
  CloseOwnedRunChats,
  PromptsWithdrawn
} from '../integrations/automations/runtime-automation-delete'
import type { OrcaRuntimeService } from '../orca-runtime'
import type { OrchestrationDb } from '../orchestration/db/orchestration-db'
import type { StructuredMailOwner } from '../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host-contract'
import { botWorkAllowed } from './bot-work-allowed'
import {
  loadBotSubsystems,
  loadedBotSubsystems,
  whenBotSubsystemsLoaded,
  type BotSubsystemsModule
} from './bot-subsystems-slot'

export function botHostInstaller(runtime: OrcaRuntimeService) {
  return (install: (bots: BotSubsystemsModule) => void): void =>
    whenBotSubsystemsLoaded((bots) => {
      const run = () => {
        if (allowed()) {
          install(bots)
        }
      }
      const allowed = botWorkAllowed(runtime, run)
      run()
    })
}

/** The database can open during construction, so check ownership when the scheduled work runs. */
export function restoreBotGroups(runtime: OrcaRuntimeService, isCurrent: () => boolean): void {
  whenBotSubsystemsLoaded((bots) => bots.startBotGroupsSoon(runtime, isCurrent))
}

export function localBotGroupsForOwnership(runtime: OrcaRuntimeService) {
  return loadedBotSubsystems()?.listLocalBotGroupsForOwnership(runtime) ?? []
}

const UNVERIFIED_GROUP_REQUEST = 'This group request can no longer be verified.'

export function assertBotGroupQueuedMessage(
  runtime: OrcaRuntimeService,
  sessionId: string,
  messageId: string
): void {
  const bots = loadedBotSubsystems()
  if (bots) {
    bots.assertBotGroupQueuedMessageAllowed(runtime, sessionId, messageId)
  } else if (isBotGroupMemberSession(sessionId)) {
    if (!isHostShuttingDown()) {
      void loadBotSubsystems().catch((error: unknown) =>
        console.warn('[bot-groups] could not load bot subsystems for queued message', error)
      )
    }
    throw new QueuedMessageAdmissionUnavailableError(new Error(UNVERIFIED_GROUP_REQUEST))
  }
}

/** Settles the room turns of prompts withdrawn from a group member's chat. */
export function settlesWithdrawnGroupTurns(runtime: OrcaRuntimeService): PromptsWithdrawn {
  return async (sessionId, messageIds) => {
    const room = await loadGroupMember(runtime, sessionId)
    await room?.groups.settleWithdrawnTurns(sessionId, messageIds)
  }
}

/** Wires a delete's room and run-chat handling to the runtime that owns their hosts. */
export function wiresAutomationDeletes(
  automation: {
    promptsWithdrawn: PromptsWithdrawn
    closeOwnedRunChats: CloseOwnedRunChats | undefined
  },
  runtime: OrcaRuntimeService
): void {
  automation.promptsWithdrawn = settlesWithdrawnGroupTurns(runtime)
  automation.closeOwnedRunChats = (host, chats) =>
    import('../integrations/automations/runtime-automation-delete').then(
      ({ closeDeletedAutomationRunChats }) =>
        closeDeletedAutomationRunChats(host, chats, {
          runtime,
          bots: runtime.bots,
          getExistingOrchestrationDb: () => runtime.getExistingOrchestrationDb(),
          listAutomations: () => runtime.listAutomations()
        })
    )
}

/** Only ordinary sessions can take mail before the group owner can verify membership. */
export function lazyBotMailOwner(runtime: OrcaRuntimeService): StructuredMailOwner {
  let owner: StructuredMailOwner | undefined
  const current = () => (owner ??= loadedBotSubsystems()?.botMailOwner(runtime))
  return {
    mailHeld: (sessionId, mailbox) => {
      const active = current()
      if (active) {
        return active.mailHeld(sessionId, mailbox)
      }
      if (!isBotGroupMemberSession(sessionId)) {
        return false
      }
      holdUnverifiedGroupMail(runtime, sessionId, mailbox)
      return true
    },
    beforeSend: (input) => {
      const active = current()
      if (!active && isBotGroupMemberSession(input.sessionId)) {
        throw new Error(UNVERIFIED_GROUP_REQUEST)
      }
      active?.beforeSend(input)
    },
    narrowBatch: (sessionId, messages, mailbox) =>
      current()?.narrowBatch(sessionId, messages, mailbox) ?? {
        messages: isBotGroupMemberSession(sessionId) ? [] : messages,
        ended: []
      }
  }
}

export function takeBotGroupRoomMail(
  runtime: OrcaRuntimeService,
  groupId: string,
  getDb: () => OrchestrationDb | null
): void {
  const db = getDb()
  const take = () => {
    if (!db || db.isClosed || db !== getDb() || !allowed()) {
      return
    }
    try {
      if (db.botGroups.retireDeletedBotGroupMail(db, groupId)) {
        return
      }
    } catch (error) {
      console.warn('[bot-groups] could not take room mail', error)
      return
    }
    const bots = loadedBotSubsystems()
    if (bots) {
      const groups = loadedBotGroups(runtime)
      if (groups) {
        bots.remoteRoomMailArrived(groups, groupId)
      }
      return
    }
    whenBotSubsystemsLoaded(take)
    void loadBotSubsystems().catch((error: unknown) =>
      console.warn('[bot-groups] could not take room mail', error)
    )
  }
  const allowed = botWorkAllowed(runtime, take)
  take()
}
