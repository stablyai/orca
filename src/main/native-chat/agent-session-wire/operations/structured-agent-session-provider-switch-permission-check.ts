import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionChangeOrigin } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { ProviderSwitchSource } from './structured-agent-session-provider-switch-commit'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentId } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { BOT_HELD_BACK_AGENTS } from '#shared/bots/core/bot-agents'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import { queuedPickPermissionMode } from './structured-agent-session-provider-handoff'

export type ProviderSwitchCommitTarget = {
  provider: string
  accountHome: AgentSessionAccountHome
  options?: Record<string, string>
  permissionMode: string | undefined
  pickedPermissionMode: string | undefined
  clientMessageId?: string
  typedBy?: AgentJournalMessageItem['typedBy']
  source?: ProviderSwitchSource
  changedBy?: AgentSessionChangeOrigin
}

class SupersededProviderSwitch extends Error {}

/** The store runs this check after its queue waits, immediately before admitting the write. */
export function providerSwitchPermissionCheck(
  deps: Pick<
    StructuredAgentSessionHostDeps,
    'store' | 'agents' | 'configuredPermissionMode' | 'openCodeProfileStatus'
  >,
  sessionId: string,
  record: AgentSessionRecord,
  target: ProviderSwitchCommitTarget
): () => void {
  return () => {
    const latest = deps.store.getRecord(sessionId)
    if (
      !latest ||
      latest.provider !== record.provider ||
      (target.provider === latest.provider &&
        (deps.openCodeProfileStatus?.(latest) !== 'removed' ||
          ('locator' in target.accountHome &&
            target.accountHome.locator.kind === 'managed' &&
            deps.openCodeProfileStatus?.({ ...latest, accountHome: target.accountHome }) !==
              'present'))) ||
      latest.lease.runtimeFence !== record.lease.runtimeFence ||
      queuedPickPermissionMode(target.provider, target.pickedPermissionMode, latest, deps) !==
        target.permissionMode
    ) {
      throw new SupersededProviderSwitch()
    }
  }
}

export function retrySupersededProviderSwitch(error: unknown): null {
  if (error instanceof SupersededProviderSwitch) {
    return null
  }
  throw error
}

/** A bot's chat never moves to an agent bots cannot run on. */
export function botChatRefusesAgent(
  deps: Pick<StructuredAgentSessionHostDeps, 'isBotHome'>,
  record: Pick<AgentSessionRecord, 'location'>,
  agent: StructuredAgentId
): boolean {
  return (
    BOT_HELD_BACK_AGENTS.some((heldBack) => heldBack === agent) &&
    deps.isBotHome?.(record.location.workspaceId) === true
  )
}
