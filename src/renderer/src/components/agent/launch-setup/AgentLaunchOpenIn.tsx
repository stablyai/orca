import { MessageSquare, SquareTerminal } from 'lucide-react'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useTranslate } from '@/i18n/use-translate'
import { chatUnavailableLabel, entrySetupLabel } from '../launch-menu/agent-menu-row-presentation'
import {
  agentPickerButtonOrder,
  type AgentPickerEntry,
  type AgentPickerSurface
} from '#shared/agent-launch/picker/agent-launch-picker'

/** The surface to open with: the one asked for when this host offers it, else the agent's default. */
export function offeredSurface(
  entry: AgentPickerEntry,
  surface: AgentPickerSurface | undefined
): AgentPickerSurface {
  return surface && entry.surfaces.includes(surface) ? surface : entry.defaultSurface
}

/** Whether the agent cannot be picked yet, or here at all. */
export function agentPickBlocked(entry: AgentPickerEntry, surface: AgentPickerSurface): boolean {
  return (
    !entry.surfaces.length ||
    entry.defaultsPending === true ||
    // A Codex chat launches with the level and speed saved on its host, which has yet to name them.
    (entry.agent === 'codex' &&
      surface === 'chat' &&
      entry.structuredDefaultsPending === true &&
      !entry.structuredDefaultsUnread)
  )
}

/** Where the agent opens: a Chat / Terminal switch that takes the pane's setup and closes the picker. */
export function AgentLaunchOpenIn({
  entry,
  surface,
  disabled,
  onChoose
}: {
  entry: AgentPickerEntry
  /** Absent while the form holds another agent. */
  surface?: AgentPickerSurface
  disabled?: boolean
  onChoose: (surface: AgentPickerSurface) => void
}) {
  const t = useTranslate()
  if (!agentPickerButtonOrder(entry).length) {
    return null
  }
  const unavailable = entry.rows.find((row) => row.kind === 'chat-unavailable')
  // Why this place refuses a chat the agent has; a disabled segment can't show it on hover.
  const chatRefused =
    !entry.surfaces.includes('chat') && unavailable?.kind === 'chat-unavailable'
      ? chatUnavailableLabel(unavailable.reason, t)
      : undefined
  const label = (next: AgentPickerSurface) =>
    next === 'chat'
      ? t('agentPicker.surfaceChat', 'Chat')
      : t('agentPicker.surfaceTerminal', 'Terminal')
  const setupLabel = entrySetupLabel(entry, t)
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2.5 pl-1">
        <span className="shrink-0 text-xs text-muted-foreground">
          {t('agentPicker.openIn', 'Open in')}
        </span>
        <ToggleGroup
          type="single"
          variant="segmented-card"
          size="xs"
          className="w-52"
          aria-label={t('agentPicker.openIn', 'Open in')}
          value={surface && entry.surfaces.includes(surface) ? surface : ''}
          disabled={disabled}
          onValueChange={(next) => {
            // Re-clicking the active surface passes empty string; still confirm and close with it.
            const chosen = next === 'chat' || next === 'terminal' ? next : surface
            if (chosen && entry.surfaces.includes(chosen)) {
              onChoose(chosen)
            }
          }}
        >
          {(['chat', 'terminal'] as const).map((next) => (
            <ToggleGroupItem key={next} value={next} disabled={!entry.surfaces.includes(next)}>
              {next === 'chat' ? (
                <MessageSquare className="size-3.5" />
              ) : (
                <SquareTerminal className="size-3.5" />
              )}
              {label(next)}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        {setupLabel ? (
          <span className="ml-auto truncate text-xs text-muted-foreground">{setupLabel}</span>
        ) : null}
      </div>
      {chatRefused ? <p className="pl-1 text-xs text-muted-foreground">{chatRefused}</p> : null}
    </div>
  )
}
