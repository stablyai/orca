import type { Translate } from '@/i18n/use-translate'
import type { AgentSessionUnavailable } from '#shared/agent-session/failures/agent-session-availability'
import type { AgentPickerEntry } from '#shared/agent-launch/picker/agent-launch-picker'
import { agentMenuRowTooOld } from '#shared/agent-launch/picker/agent-launch-picker-rows'
import { getAgentSessionOptionLaunchCatalog } from '#shared/agent-session/options/agent-session-option-catalog'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import { chatUnavailableLabel, entrySetupLabel } from './launch-menu/agent-menu-row-presentation'

/** What an agent whose models are not listed is waiting for; undefined when it just picks its own. */
export function agentStartDetail(entry: AgentPickerEntry, t: Translate): string | undefined {
  if (entry.rows.some(agentMenuRowTooOld)) {
    return chatUnavailableLabel('too-old', t)
  }
  const setup = entrySetupLabel(entry, t)
  if (setup) {
    return setup
  }
  return (
    agentUnavailableLabel(entry.catalog.unavailable, t) ??
    // A list already shown is only being refreshed.
    (entry.catalogRead === 'pending' && entry.catalog.origin === 'unknown'
      ? t('agentPicker.catalogLoading', 'Loading models…')
      : undefined)
  )
}

export function agentUnavailableLabel(
  unavailable: AgentSessionUnavailable | undefined,
  t: Translate
): string | undefined {
  return unavailable?.reason === 'cliMissing'
    ? chatUnavailableLabel('not-installed', t)
    : unavailable?.reason === 'notSignedIn'
      ? t('components.native-chat.usage.signedOut', 'Not signed in')
      : unavailable?.reason === 'agentCommandNotRunnable'
        ? t('agentPicker.commandNotRunnable', 'Command can’t run')
        : undefined
}

/** It needs an install, update or sign-in before its chat can answer. */
export function agentStartBlocked(entry: AgentPickerEntry): boolean {
  return (
    entry.catalog.unavailable !== undefined ||
    entry.rows.some((row) => agentMenuRowTooOld(row) || (row.kind === 'chat' && row.setup))
  )
}

/** Some agents take a model only over chat: their terminal has no flag for it. */
export function terminalIgnoresModel(agent: AgentPickerEntry['agent']): boolean {
  return !getAgentSessionOptionLaunchCatalog(agent)?.modelApply.launchArgs
}

/** OpenCode takes a level only through config Orca writes for a 2.x launch on the host itself. */
export function terminalIgnoresEffort(
  { agent, catalog, rows }: Pick<AgentPickerEntry, 'agent' | 'catalog' | 'rows'>,
  model: string | undefined
): boolean {
  return (
    (agent === 'opencode' && parseExecutionHostId(rows[0]?.executionHostId)?.kind === 'ssh') ||
    (catalog.origin !== 'unknown' &&
      catalog.models.some((row) => row.id === model && row.terminalIgnoresEffort))
  )
}
