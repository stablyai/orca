import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import type { WslHostDeferredUpdate } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import {
  wslHostDeferredUpdateAction,
  wslHostDeferredUpdateRequest,
  type WslHostDeferredUpdateRequest
} from './wsl-host-deferred-update-action'

/** A WSL host row's Update for its deferred update; nothing when Update cannot apply it. */
export function WslHostDeferredUpdateButton({
  deferred,
  disabled,
  onUpdate,
  onConfirmFirst
}: {
  deferred: WslHostDeferredUpdate | null | undefined
  disabled: boolean
  onUpdate: (request: WslHostDeferredUpdateRequest) => void
  /** Opens the row's Update anyway confirm, for a server that stopped and couldn't restart. */
  onConfirmFirst: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (wslHostDeferredUpdateAction(deferred) === 'repair-stopped-server') {
    return (
      <Button
        type="button"
        size="xs"
        variant="outline"
        disabled={disabled}
        onClick={onConfirmFirst}
      >
        {t('auto.components.settings.managedServers.row.update', 'Update')}
      </Button>
    )
  }
  const request = wslHostDeferredUpdateRequest(deferred)
  if (!request) {
    return null
  }
  return (
    <Button
      type="button"
      size="xs"
      variant="outline"
      disabled={disabled}
      onClick={() => onUpdate(request)}
    >
      {request.pastLiveTerminals
        ? t(
            'auto.components.settings.wslHosts.updateKeepingTerminals',
            'Update now (terminals keep running)'
          )
        : t('auto.components.settings.managedServers.row.update', 'Update')}
    </Button>
  )
}
