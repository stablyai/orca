import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type {
  PickedJiraConnection,
  PickedLinearConnection
} from '../integrations/picked-integration-connections'

/** An open dialog and its typed key belong to one host: picking another closes it. */
export function useHostDialogOpen(hostKey: string | undefined): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false)
  const [shownHostKey, setShownHostKey] = useState(hostKey)
  if (shownHostKey !== hostKey) {
    setShownHostKey(hostKey)
    setOpen(false)
  }
  return [open && shownHostKey === hostKey, setOpen]
}

/** Adds or manages a tracker's key, or retries a picked host that gave no answer. */
export function TrackerAccessButton({
  picked,
  connected,
  addLabel,
  manageLabel,
  className,
  onAdd,
  onManage
}: {
  /** Undefined while the default host owns the key. */
  picked: PickedLinearConnection | PickedJiraConnection | undefined
  connected: boolean
  addLabel: string
  manageLabel: string
  className?: string
  onAdd: () => void
  onManage: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (picked?.unreachableNote) {
    return picked.canRecheck ? (
      <Button
        type="button"
        size="sm"
        className={className}
        disabled={picked.rechecking}
        onClick={picked.recheck}
      >
        {t('auto.components.settings.TasksPane.retryConnection', 'Try again')}
      </Button>
    ) : null
  }
  return (
    <Button
      type="button"
      size="sm"
      variant={connected ? 'outline' : 'default'}
      className={className}
      disabled={!connected && (picked?.checking || Boolean(picked?.writeBlockedNote))}
      onClick={connected ? onManage : onAdd}
    >
      {connected ? manageLabel : addLabel}
    </Button>
  )
}
