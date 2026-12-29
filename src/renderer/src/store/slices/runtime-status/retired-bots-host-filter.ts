// #68266 QA: the Bots Hosts menu lists a computer only while it runs a bot. A pruned Bots filter left
// naming none of those (say, only Local with no bots) read as "1 filter active" with nothing to
// uncheck, and hid every bot of a machine paired again. So it falls back to All hosts instead.
import { readBots } from '@/lib/bot-catalog-snapshot'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import {
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  getManagedOrcadSshTargetId,
  type ManagedOrcadEnvironmentSummary
} from '../../../../../shared/execution-host/managed-orcad-execution-host'
import type { VisibleWorkspaceHostIds } from '../../../../../shared/ui-chrome/ui-chrome-types'

export type BotsMenuListsHost = (hostId: ExecutionHostId) => boolean

/**
 * The hosts the Bots menu lists, as botSidebarHostOptions picks them: one that runs a bot or bot
 * group of this account (a shared agent's host never), a managed server's row by either of its ids.
 */
export function readBotsMenuListsHost(
  environments: readonly ManagedOrcadEnvironmentSummary[]
): BotsMenuListsHost {
  const running = new Set<ExecutionHostId>(
    [...readBots(), ...readBotGroups()]
      .map((owner) => owner.hostId)
      .filter((hostId) => !isSharedBotHost(hostId))
  )
  const sameMachine = new Map<ExecutionHostId, ExecutionHostId>()
  for (const environment of environments) {
    const targetId = getManagedOrcadSshTargetId(environment)
    if (targetId) {
      const runtimeHostId = toRuntimeExecutionHostId(environment.id.trim())
      const sshHostId = toSshExecutionHostId(targetId)
      sameMachine.set(runtimeHostId, sshHostId)
      sameMachine.set(sshHostId, runtimeHostId)
    }
  }
  return (hostId) => {
    const other = sameMachine.get(hostId)
    return running.has(hostId) || (other !== undefined && running.has(other))
  }
}

/** A pruned Bots filter; All hosts (null) when it names no host the Bots menu lists. */
export function botsHostFilterAfterPrune(
  kept: VisibleWorkspaceHostIds,
  listed: BotsMenuListsHost
): VisibleWorkspaceHostIds {
  return kept && kept.some((hostId) => listed(hostId)) ? kept : null
}
