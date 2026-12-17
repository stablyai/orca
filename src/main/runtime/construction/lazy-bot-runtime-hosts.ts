import { isBotGroupMemberSession } from '../../../shared/bots/bot-group'
import { isHostShuttingDown, pendingHostQuitVeto } from '../../startup/quit/host-shutdown-state'
import type { OrcaRuntimeService } from '../orca-runtime'
import type { OrchestrationDb } from '../orchestration/db/orchestration-db'
import type { StructuredMailOwner } from '../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host-contract'
import {
  loadBotSubsystems,
  loadedBotSubsystems,
  whenBotSubsystemsLoaded,
  type BotSubsystemsModule
} from './bot-subsystems-slot'

/** Several recovery steps can hit the same quit fence. Resume once, only on a veto. */
function botWorkAllowed(runtime: OrcaRuntimeService, retry: () => void): () => boolean {
  let waiting = false
  return () => {
    if (waiting || isHostShuttingDown()) {
      return false
    }
    const veto = pendingHostQuitVeto()
    if (veto) {
      waiting = true
      void veto
        .then(() => {
          waiting = false
          retry()
        })
        .catch((error: unknown) =>
          console.warn('[bots] could not resume after canceled quit', error)
        )
      return false
    }
    return !runtime.windowOwnership.isFrozenForQuit()
  }
}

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
  whenBotSubsystemsLoaded((bots) => {
    const start = () => {
      if (isCurrent() && !isHostShuttingDown()) {
        bots.startBotGroupsSoon(runtime, () => isCurrent() && allowed())
      }
    }
    const allowed = botWorkAllowed(runtime, start)
    start()
  })
}

export function localBotGroupsForOwnership(runtime: OrcaRuntimeService) {
  return loadedBotSubsystems()?.listLocalBotGroupsForOwnership(runtime) ?? []
}

export function assertBotGroupQueuedMessage(
  runtime: OrcaRuntimeService,
  sessionId: string,
  messageId: string
): void {
  const bots = loadedBotSubsystems()
  if (bots) {
    bots.assertBotGroupQueuedMessageAllowed(runtime, sessionId, messageId)
  } else if (isBotGroupMemberSession(sessionId)) {
    throw new Error('This group request can no longer be verified.')
  }
}

/** Only ordinary sessions can take mail before the group owner can verify membership. */
export function lazyBotMailOwner(runtime: OrcaRuntimeService): StructuredMailOwner {
  let owner: StructuredMailOwner | null = null
  const current = () => (owner ??= loadedBotSubsystems()?.botMailOwner(runtime) ?? null)
  return {
    mailHeld: (sessionId) => current()?.mailHeld(sessionId) ?? isBotGroupMemberSession(sessionId),
    beforeSend: (input) => {
      const active = current()
      if (!active && isBotGroupMemberSession(input.sessionId)) {
        throw new Error('This group request can no longer be verified.')
      }
      active?.beforeSend(input)
    },
    narrowBatch: (sessionId, messages) =>
      current()?.narrowBatch(sessionId, messages) ?? {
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
    const bots = loadedBotSubsystems()
    if (bots) {
      bots.remoteRoomMailArrived(bots.runtimeBotGroups(runtime), groupId)
      return
    }
    // Keep the address across failed imports. Startup scans only rooms that still exist.
    whenBotSubsystemsLoaded(take)
    void loadBotSubsystems().catch((error: unknown) =>
      console.warn('[bot-groups] could not take room mail', error)
    )
  }
  const allowed = botWorkAllowed(runtime, take)
  take()
}
