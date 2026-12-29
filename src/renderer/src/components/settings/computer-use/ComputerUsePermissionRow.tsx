import type { ReactNode } from 'react'
import { ExternalLink } from 'lucide-react'
import type {
  ComputerUsePermissionId,
  ComputerUsePermissionStatus
} from '../../../../../shared/computer/computer-use-permissions-types'
import { Button } from '../../ui/button'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'

export type ComputerUsePermissionDefinition = {
  id: ComputerUsePermissionId
  labelKey: string
  labelDefault: string
  descriptionKey: string
  descriptionDefault: string
  icon: ReactNode
}

function statusLabel(
  status: ComputerUsePermissionStatus | undefined,
  t: Translate = translate
): string {
  switch (status) {
    case 'granted':
      return t('auto.components.settings.ComputerUsePane.statusGranted', 'Granted')
    case 'unsupported':
      return t('auto.components.settings.ComputerUsePane.statusUnsupported', 'macOS only')
    case 'not-granted':
    case undefined:
      return t('auto.components.settings.ComputerUsePane.statusNotEnabled', 'Not enabled')
  }
}

function statusClass(status: ComputerUsePermissionStatus | undefined): string {
  if (status === 'granted') {
    return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
  }
  return 'border-border bg-muted text-muted-foreground'
}

export function ComputerUsePermissionRow({
  permission,
  status,
  disabled,
  onOpen
}: {
  permission: ComputerUsePermissionDefinition
  status: ComputerUsePermissionStatus | undefined
  disabled: boolean
  onOpen: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div data-settings-row="" className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
      <div className="flex min-w-0 grow basis-48 items-start gap-3">
        <div className="mt-0.5 text-muted-foreground">{permission.icon}</div>
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">
              {t(permission.labelKey, permission.labelDefault)}
            </span>
            <span
              className={`rounded-full border px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider ${statusClass(
                status
              )}`}
            >
              {statusLabel(status, t)}
            </span>
          </div>
          <p className="text-xs text-muted-foreground">
            {t(permission.descriptionKey, permission.descriptionDefault)}
          </p>
        </div>
      </div>
      <div className="ml-auto flex shrink-0 justify-end">
        <Button
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={onOpen}
          className="gap-1.5"
        >
          <ExternalLink className="size-3.5" />
          {t('auto.components.settings.ComputerUsePane.45f8e22c2e', 'Open')}
        </Button>
      </div>
    </div>
  )
}
