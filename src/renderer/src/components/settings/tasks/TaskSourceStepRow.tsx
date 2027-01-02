import { useState, type ReactNode } from 'react'
import type { IntegrationCardConnection } from '@/components/integrations/task-trackers/integration-card-connection'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { StepBadge, type StepState } from '../setup-guide/SetupStepBadge'
import { cn } from '@/lib/class-names'

type TaskSourceStepRowProps = {
  index: number
  state: StepState
  title: string
  titleAccessory?: ReactNode
  description?: string
  /** Shown in place of the description, such as why the picked host gave no answer. */
  note?: ReactNode
  action?: ReactNode
  children?: ReactNode
  className?: string
}

export function TaskSourceStepRow({
  index,
  state,
  title,
  titleAccessory,
  description,
  note,
  action,
  children,
  className
}: TaskSourceStepRowProps): React.JSX.Element {
  return (
    <li className={cn('py-3', className)}>
      <div className="flex items-start gap-3">
        <StepBadge index={index} state={state} />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <p className="text-sm font-medium text-foreground">{title}</p>
                {titleAccessory}
              </div>
              {note || description ? (
                <p className="text-xs text-muted-foreground">{note ?? description}</p>
              ) : null}
            </div>
            {action ? <div className="shrink-0">{action}</div> : null}
          </div>
          {children}
        </div>
      </div>
    </li>
  )
}

/** An open dialog, its typed key and a pending answer belong to one host and pairing: another one closes it. */
export function useHostDialogOpen(hostKey: string) {
  const [open, setOpen] = useState(false)
  const [shownHostKey, setShownHostKey] = useState(hostKey)
  if (shownHostKey !== hostKey) {
    setShownHostKey(hostKey)
    setOpen(false)
  }
  return [open, setOpen] as const
}

/** Adds or manages a tracker's key, or retries a picked host that gave no answer. */
export function TrackerAccessButton(props: {
  access: IntegrationCardConnection<unknown, never, never, unknown>
  connected: boolean
  children: ReactNode
  className?: string
  onClick: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { access, connected } = props
  const unreachable = Boolean(access.unreachableNote)
  // The default host takes a key while its access is still being read; a picked one has to answer first.
  const pending = access.dialogHost !== undefined && access.checking
  const blocked = !connected && (pending || access.writeBlockedNote !== null)
  return (
    <Button
      type="button"
      size="sm"
      className={props.className}
      variant={connected ? 'outline' : 'default'}
      hidden={unreachable && !access.canRecheck}
      disabled={unreachable ? access.rechecking : blocked}
      onClick={unreachable ? access.recheck : props.onClick}
    >
      {unreachable
        ? t('auto.components.settings.TasksPane.retryConnection', 'Try again')
        : props.children}
    </Button>
  )
}
