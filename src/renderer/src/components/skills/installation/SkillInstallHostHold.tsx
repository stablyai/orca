import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { WslHostHold } from '@/runtime/hosts/wsl/use-wsl-host-hold'
import { startWslHostAndReloadProjects } from '@/runtime/hosts/wsl/wsl-host-user-start'

/** The chosen WSL host can't take an install yet. Choosing it never boots the distro; Start does. */
export function SkillInstallHostHold({ hold }: { hold: WslHostHold }): React.JSX.Element {
  const t = useTranslate()
  const { distro, environmentId, connecting } = hold
  return (
    <div className="flex min-h-7 items-center justify-between gap-3 text-xs text-muted-foreground">
      <p className="flex min-w-0 items-center gap-2 wrap-anywhere" role="status">
        {connecting ? <Loader2 className="size-3 shrink-0 animate-spin" /> : null}
        {connecting
          ? t('components.native-chat.hostOutage.connecting', 'Connecting to {{distro}}…', {
              distro
            })
          : t('components.native-chat.hostOutage.stopped', '{{distro}} is stopped', { distro })}
      </p>
      {connecting ? null : (
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={() => void startWslHostAndReloadProjects(environmentId)}
        >
          {t('components.native-chat.hostOutage.startDistro', 'Start {{distro}}', { distro })}
        </Button>
      )}
    </div>
  )
}
