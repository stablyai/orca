import { Loader2, MonitorCog } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { appStoreActions } from '@/store/actions'
import { COMPUTER_USE_PERMISSION_REFRESH_EVENT } from './use-computer-use-permission-status'

export function ComputerUseAccessButton(): React.JSX.Element {
  const t = useTranslate()
  const [opening, setOpening] = useState(false)

  const openPermissions = async (): Promise<void> => {
    setOpening(true)
    appStoreActions.recordFeatureInteraction('computer-use-setup')
    try {
      const result = await window.api.computerUsePermissions.openSetup()
      if (result.openedSettings || result.launchedHelper) {
        toast.message(
          t(
            'auto.components.feature.wall.AgentCapabilitiesSetupAction.e9eb197e12',
            'Opened Computer Use permissions'
          )
        )
      } else {
        // No navigation occurred; refresh permission status directly.
        window.dispatchEvent(new Event(COMPUTER_USE_PERMISSION_REFRESH_EVENT))
      }
    } catch (error) {
      toast.error(
        extractIpcErrorMessage(
          error,
          t(
            'auto.components.settings.ComputerUsePane.5c45349665',
            'Could not open Computer Use permissions'
          )
        )
      )
    }
  }

  return (
    <div className="mt-6 flex items-center">
      <Button
        type="button"
        disabled={opening}
        onClick={() => void openPermissions().finally(() => setOpening(false))}
      >
        {opening ? <Loader2 className="size-4 animate-spin" /> : <MonitorCog className="size-4" />}
        {t(
          'auto.components.feature.wall.AgentCapabilitiesSetupAction.grantMacosAccess',
          'Grant macOS access'
        )}
      </Button>
    </div>
  )
}
