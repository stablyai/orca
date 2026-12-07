import { useTranslate } from '@/i18n/use-translate'
import { AgentLaunchSurfaceButtons } from './AgentLaunchSetupFooter'
import { chatUnavailableLabel, entrySetupLabel } from './launch-menu/agent-menu-row-presentation'
import {
  agentPickerButtonOrder,
  type AgentPickerEntry,
  type AgentPickerSurface
} from '../../../../shared/agent-launch/picker/agent-launch-picker'

/** Open as chat or terminal: each takes the pane's setup and closes, like the launch buttons. */
export function AgentLaunchOpenAs({
  entry,
  disabled,
  onChoose
}: {
  entry: AgentPickerEntry
  disabled?: boolean
  onChoose: (surface: AgentPickerSurface) => void
}) {
  const t = useTranslate()
  const order = agentPickerButtonOrder(entry)
  if (!order.length) {
    return null
  }
  const unavailable = entry.rows.find((row) => row.kind === 'chat-unavailable')
  // Why this place refuses a chat the agent has; a disabled button can't show it on hover.
  const chatRefused =
    !entry.surfaces.includes('chat') && unavailable?.kind === 'chat-unavailable'
      ? chatUnavailableLabel(unavailable.reason, t)
      : undefined
  const reasons: Partial<Record<AgentPickerSurface, string>> = {
    chat: entry.surfaces.includes('chat')
      ? undefined
      : (chatRefused ?? t('agentPicker.noChat', 'No chat for {{agent}}', { agent: entry.label })),
    terminal: entry.surfaces.includes('terminal')
      ? undefined
      : t('agentPicker.noTerminal', 'No terminal for {{agent}}', { agent: entry.label })
  }
  // A surface the agent lacks stays as a disabled button that says why.
  const missing = (['chat', 'terminal'] as const).filter((surface) => !order.includes(surface))
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center">
        <AgentLaunchSurfaceButtons
          entry={entry}
          surfaces={[...missing, ...order]}
          verb="open"
          disabled={disabled}
          unavailable={reasons}
          primary={entry.defaultSurface}
          onSelect={onChoose}
        />
        {entrySetupLabel(entry, t) ? (
          <span className="ml-auto text-xs text-muted-foreground">{entrySetupLabel(entry, t)}</span>
        ) : null}
      </div>
      {chatRefused ? <p className="text-xs text-muted-foreground">{chatRefused}</p> : null}
    </div>
  )
}
