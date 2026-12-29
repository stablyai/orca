import type { Translate } from '@/i18n/use-translate'
import type { AgentSessionUnavailable } from '#shared/agent-session/failures/agent-session-availability'
import type { AgentPickerEntry } from '#shared/agent-launch/picker/agent-launch-picker'
import { agentPickerListsModels } from '#shared/agent-launch/picker/agent-launch-picker-groups'
import { agentMenuRowTooOld } from '#shared/agent-launch/picker/agent-launch-picker-rows'
import { getAgentSessionOptionLaunchCatalog } from '#shared/agent-session/options/agent-session-option-catalog'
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

/** The menu's "Claude default" row, ticked when the list is in and names no model. Codex's list always names one in the end. */
export function agentDefaultRowLabel(entry: AgentPickerEntry, t: Translate): string | undefined {
  return entry.catalog.origin !== 'unknown' &&
    agentPickerListsModels(entry) &&
    !getAgentSessionOptionLaunchCatalog(entry.agent)?.hostListingNamesConfiguredModel
    ? t('agentPicker.useAgentDefault', '{{agent}} default', { agent: entry.label })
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
