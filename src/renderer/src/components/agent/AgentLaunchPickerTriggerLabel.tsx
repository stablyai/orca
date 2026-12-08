import type { ReactNode } from 'react'
import { MessageSquare, SquareTerminal } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { AgentPickerSurface } from '../../../../shared/agent-launch/picker/agent-launch-picker'

/** Where an agent opens, as the field and its accessible name say it. */
export function agentSurfaceName(surface: AgentPickerSurface, t: Translate): string {
  return surface === 'chat'
    ? t('agentPicker.surfaceChat', 'Chat')
    : t('agentPicker.surfaceTerminal', 'Terminal')
}

/** The agent field's closed face: an icon, the label and its muted detail. `muted` reads the label as
 *  a placeholder, for a choice that names no agent. */
export function AgentLaunchPickerTriggerLabel({
  icon,
  label,
  detail,
  muted,
  surface
}: {
  icon: ReactNode
  label: string
  detail?: string
  muted?: boolean
  /** Shown right-aligned and muted: where the agent opens. */
  surface?: AgentPickerSurface
}) {
  const t = useTranslate()
  return (
    <>
      {icon}
      <span className={cn('min-w-0 flex-1 truncate text-left', muted && 'text-muted-foreground')}>
        {label}
        {detail ? <span className="text-muted-foreground"> · {detail}</span> : null}
      </span>
      {surface ? (
        <span
          className="flex shrink-0 items-center gap-1.5 text-muted-foreground"
          aria-hidden="true"
        >
          {surface === 'chat' ? (
            <MessageSquare className="size-3.5" />
          ) : (
            <SquareTerminal className="size-3.5" />
          )}
          {agentSurfaceName(surface, t)}
        </span>
      ) : null}
    </>
  )
}
