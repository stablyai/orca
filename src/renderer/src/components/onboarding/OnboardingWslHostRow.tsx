import { useRef, useState } from 'react'
import { Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { PortalContainerContext } from '@/components/ui/portal-container-context'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { sameWslDistroName } from '../../../../shared/file-access/windows-path-access'
import { isWslHostRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  AddRemoteHostDialog,
  type AddRemoteHostMode
} from '../sidebar/host-admission/ssh/AddRemoteHostDialog'
import { ShellIcon } from '../terminal/shells/ShellIcon'

/** In place of the WSL shell card where a distro can become a host. */
export function OnboardingWslHostRow({
  distros,
  dialogContainer
}: {
  distros: readonly string[]
  /** The onboarding overlay, which covers dialogs portaled to the body. */
  dialogContainer: HTMLElement | null
}): React.JSX.Element {
  const t = useTranslate()
  const [dialogMode, setDialogMode] = useState<AddRemoteHostMode | null>(null)
  const intlLocale = useIntlLocale()
  const environments = useAppStoreKey('runtimeEnvironments')
  const hosts = environments
    .filter(isWslHostRuntimeEnvironment)
    .map((environment) => environment.orcadDeployment.distro)
  const allAdded = distros.every((distro) => hosts.some((host) => sameWslDistroName(host, distro)))
  const rowRef = useRef<HTMLDivElement>(null)
  const addButtonRef = useRef<HTMLButtonElement>(null)
  return (
    <div
      ref={rowRef}
      tabIndex={-1}
      className="flex items-center justify-between gap-3 rounded-xl border border-border bg-muted/20 px-4 py-3 outline-none"
    >
      <div className="flex min-w-0 items-start gap-3">
        <span className="mt-0.5 shrink-0">
          <ShellIcon shell="wsl.exe" size={18} />
        </span>
        <div className="min-w-0 space-y-1">
          <div className="text-sm font-medium text-foreground">
            {t('components.onboarding.wslHost.title', 'Working in WSL?')}
          </div>
          {hosts.length > 0 ? (
            <p
              className="flex items-center gap-1.5 text-[13px] leading-relaxed text-foreground"
              role="status"
            >
              <Check className="size-3.5 shrink-0" />
              {t('auto.components.sidebar.AddWslHostDialogBody.added', '{{value0}} added.', {
                value0: new Intl.ListFormat(intlLocale, { type: 'conjunction' }).format(hosts)
              })}
            </p>
          ) : (
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              {t(
                'components.onboarding.wslHost.description',
                'Add your distro as a host. Git, files and terminals then run inside the distro.'
              )}
            </p>
          )}
        </div>
      </div>
      {allAdded ? null : (
        <Button
          ref={addButtonRef}
          type="button"
          variant="outline"
          size="sm"
          className="shrink-0"
          onClick={() => setDialogMode('wsl')}
        >
          {t('auto.components.settings.wslHosts.add', 'Add WSL distro')}
        </Button>
      )}
      <PortalContainerContext.Provider value={dialogContainer}>
        <AddRemoteHostDialog
          mode={dialogMode}
          onOpenChange={setDialogMode}
          onCloseAutoFocus={() => (addButtonRef.current ?? rowRef.current)?.focus()}
        />
      </PortalContainerContext.Provider>
    </div>
  )
}
