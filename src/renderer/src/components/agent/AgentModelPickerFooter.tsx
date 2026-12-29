import { Switch } from '@/components/ui/switch'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { chatUnavailableLabel, entrySetupLabel } from './launch-menu/agent-menu-row-presentation'
import { agentPickBlocked } from './AgentLaunchOpenIn'
import { AgentLaunchSetupSelectFooter } from './AgentLaunchSetupFooter'
import { AgentPickerCatalogStatus } from './AgentPickerCatalogStatus'
import { terminalIgnoresModel } from './agent-model-start-detail'
import { useAgentLaunchSetupState, useDemandSetupModelEfforts } from './agent-launch-setup-state'
import type { AgentPickerEdit } from '#shared/agent-launch/picker/agent-launch-picker-edits'
import type {
  AgentPickerDraft,
  AgentPickerEntry,
  AgentPickerSurface
} from '#shared/agent-launch/picker/agent-launch-picker'

/** Why this agent can't chat here, or what its chat asks for first. */
function chatNote(entry: AgentPickerEntry, t: Translate): string | undefined {
  if (entry.surfaces.includes('chat')) {
    return entrySetupLabel(entry, t)
  }
  const refused = entry.rows.find((row) => row.kind === 'chat-unavailable')
  return refused?.kind === 'chat-unavailable' ? chatUnavailableLabel(refused.reason, t) : undefined
}

/** How the picked model starts, always in the same place and always about the checked row. */
export function AgentModelPickerFooter({
  entry,
  draft,
  disabled,
  onEdit,
  onSurface
}: {
  entry: AgentPickerEntry
  draft: AgentPickerDraft
  disabled?: boolean
  onEdit: (edit: AgentPickerEdit) => void
  onSurface: (surface: AgentPickerSurface) => void
}): React.JSX.Element {
  const t = useTranslate()
  const state = useAgentLaunchSetupState(entry, draft, disabled, true)
  const { currentModel, hasModels } = state
  useDemandSetupModelEfforts(entry, currentModel)
  const unavailable = !hasModels && entry.catalog.unavailable !== undefined
  const inTerminal = draft.surface === 'terminal'
  const modelIgnored =
    inTerminal && terminalIgnoresModel(entry.agent) && (hasModels || currentModel !== undefined)
  const setupNote = chatNote(entry, t)
  const failed = unavailable || (!hasModels && entry.catalogRead === 'failed')
  const note = modelIgnored
    ? t(
        'agentPicker.terminalIgnoresModel',
        '{{agent}} uses its own model in the terminal. Your pick applies to chats.',
        { agent: entry.label }
      )
    : setupNote
  return (
    <div data-agent-model-setup="" className="shrink-0">
      <AgentLaunchSetupSelectFooter
        entry={entry}
        draft={draft}
        // Nothing to tune while the agent can't start, or where its terminal takes no such choice.
        optionRows={unavailable || modelIgnored ? [] : state.optionRows}
        currentModel={currentModel}
        installed
        searching={false}
        disabled={disabled}
        density="switcher"
        onEdit={onEdit}
      />
      {entry.surfaces.length > 1 || note || (failed && state.catalogMessage) ? (
        <div className="border-t border-border px-3 py-1.5">
          {entry.surfaces.length > 1 ? (
            <label className="flex h-6 cursor-pointer items-center justify-between gap-2 text-xs">
              {t('agentPicker.openInTerminal', 'Open in terminal')}
              <Switch
                size="compact"
                checked={inTerminal}
                disabled={disabled || (inTerminal && agentPickBlocked(entry, 'chat'))}
                onCheckedChange={(on) => onSurface(on ? 'terminal' : 'chat')}
              />
            </label>
          ) : null}
          {note ? <p className="pb-0.5 text-xs leading-4 text-muted-foreground">{note}</p> : null}
          {failed && !setupNote && state.catalogMessage ? (
            <div className="-mx-2.5">
              <AgentPickerCatalogStatus
                entry={entry}
                message={state.catalogMessage}
                retryable={state.catalogRetryable}
              />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
