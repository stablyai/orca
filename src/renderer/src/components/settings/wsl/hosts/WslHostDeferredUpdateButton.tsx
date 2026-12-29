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
  /** Opens the row's Update anyway confirmation. */
  onConfirmFirst: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!wslHostDeferredUpdateAction(deferred)) {
    return null
  }
  const request = wslHostDeferredUpdateRequest(deferred)
  return (
    <Button
      type="button"
      size="xs"
      variant="outline"
      disabled={disabled}
      onClick={request ? () => onUpdate(request) : onConfirmFirst}
    >
      {request?.pastLiveTerminals
        ? t(
            'auto.components.settings.wslHosts.updateKeepingTerminals',
            'Update now (terminals keep running)'
          )
        : t('auto.components.settings.managedServers.row.update', 'Update')}
    </Button>
  )
}
