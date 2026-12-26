import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { PortalContainerContext } from '@/components/ui/portal-container-context'
import { useTranslate } from '@/i18n/use-translate'
import {
  AddRemoteHostDialog,
  type AddRemoteHostMode
} from '../sidebar/host-admission/ssh/AddRemoteHostDialog'
import { ShellIcon } from '../terminal/shells/ShellIcon'

/** In place of the WSL shell card where a distro can become a host. */
export function OnboardingWslHostRow({
  dialogContainer
}: {
  /** The onboarding overlay, which covers dialogs portaled to the body. */
  dialogContainer: HTMLElement | null
}): React.JSX.Element {
  const t = useTranslate()
  const [dialogMode, setDialogMode] = useState<AddRemoteHostMode | null>(null)
  const addButtonRef = useRef<HTMLButtonElement>(null)
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border bg-muted/20 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-start gap-3">
        <span className="mt-0.5 shrink-0">
          <ShellIcon shell="wsl.exe" size={18} />
        </span>
        <div className="min-w-0 space-y-1">
          <div className="text-sm font-medium text-foreground">
            {t('components.onboarding.wslHost.title', 'Working in WSL?')}
          </div>
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {t(
              'components.onboarding.wslHost.description',
              'Add your distro as a host. Git, files and terminals then run inside the distro.'
            )}
          </p>
        </div>
      </div>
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
      <PortalContainerContext.Provider value={dialogContainer}>
        <AddRemoteHostDialog
          mode={dialogMode}
          onOpenChange={setDialogMode}
          onCloseAutoFocus={() => addButtonRef.current?.focus()}
        />
      </PortalContainerContext.Provider>
    </div>
  )
}
