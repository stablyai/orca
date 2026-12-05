import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import type { WslHostDeferredUpdate } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import {
  wslHostDeferredUpdateRequest,
  type WslHostDeferredUpdateRequest
} from './wsl-host-deferred-update-action'

/** A WSL host row's Update for its deferred update; nothing when Update cannot apply it. */
export function WslHostDeferredUpdateButton({
  deferred,
  disabled,
  onUpdate
}: {
  deferred: WslHostDeferredUpdate | null | undefined
  disabled: boolean
  onUpdate: (request: WslHostDeferredUpdateRequest) => void
}): React.JSX.Element | null {
  const t = useTranslate()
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
