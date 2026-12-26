import type React from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { Button } from '../../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger
} from '../../ui/dropdown-menu'
import { OrcaLogoSettingsIcon } from '../page/orca-logo-settings-icon'
import { OpenInApplicationIcon } from '@/lib/files/os-open/open-in-app-catalog'
import { getFileExplorerApplication } from '../../../../../shared/editor/launch/open-in-applications'
import type { OpenInSettings } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { useTranslate } from '@/i18n/use-translate'

export function OpenInAppDropdown({
  label,
  disabled,
  onCloseAutoFocus,
  children
}: {
  label: string
  disabled?: boolean
  onCloseAutoFocus?: React.ComponentProps<typeof DropdownMenuContent>['onCloseAutoFocus']
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" size="sm" disabled={disabled} className="shrink-0">
          <span className="max-w-52 truncate">{label}</span>
          <ChevronDown className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64" onCloseAutoFocus={onCloseAutoFocus}>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function FileClickAppDropdown({
  settings,
  onChange
}: {
  settings: OpenInSettings
  onChange: (id: string | null) => void
}): React.JSX.Element {
  const t = useTranslate()
  const selected = getFileExplorerApplication(settings)
  const builtIn = t('settings.openIn.builtIn', 'Orca editor')
  return (
    <OpenInAppDropdown label={selected?.label ?? builtIn}>
      {[null, ...(settings.openInApplications ?? [])].map((app) => {
        const active = selected?.id === app?.id
        return (
          <DropdownMenuItem
            key={app ? `app:${app.id}` : 'orca'}
            role="menuitemradio"
            aria-checked={active}
            onSelect={() => onChange(app?.id ?? null)}
          >
            {app ? (
              <OpenInApplicationIcon application={app} size={14} />
            ) : (
              <OrcaLogoSettingsIcon className="size-3.5" />
            )}
            <span className="min-w-0 truncate">{app?.label ?? builtIn}</span>
            {active && (
              <DropdownMenuShortcut>
                <Check className="size-3" />
              </DropdownMenuShortcut>
            )}
          </DropdownMenuItem>
        )
      })}
    </OpenInAppDropdown>
  )
}
