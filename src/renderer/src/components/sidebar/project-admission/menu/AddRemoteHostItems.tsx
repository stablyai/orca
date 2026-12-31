import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { getWslHostsPausedShortLabel } from '@/runtime/hosts/wsl/wsl-host-row-status'
import type { AddRemoteHostMode } from '../../host-admission/ssh/AddRemoteHostDialog'
import {
  useWslHostsAcceptNewWork,
  useWslHostsPaused
} from '../../../../runtime/hosts/wsl/use-wsl-hosts-enabled'

/** The ways to add another computer, for a submenu. */
export function AddRemoteHostItems({
  onSelect
}: {
  onSelect: (mode: AddRemoteHostMode) => void
}): React.JSX.Element {
  const t = useTranslate()
  const wslHostsAcceptNewWork = useWslHostsAcceptNewWork()
  const wslHostsPaused = useWslHostsPaused()
  const wslHostsPausedNote = wslHostsPaused ? getWslHostsPausedShortLabel(t) : undefined
  return (
    <>
      <DropdownMenuItem onSelect={() => onSelect('ssh')}>
        <span className="flex flex-col items-start gap-0.5 py-0.5">
          <span className="text-xs font-medium text-foreground">
            {t('auto.components.sidebar.AddRepoHostSelector.addSshHost', 'Add SSH host')}
          </span>
          <span className="text-[11px] text-muted-foreground">
            {t(
              'auto.components.sidebar.AddRepoHostSelector.addSshHostDetail',
              'Connect to a machine over SSH.'
            )}
          </span>
        </span>
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => onSelect('server')}>
        <span className="flex flex-col items-start gap-0.5 py-0.5">
          <span className="text-xs font-medium text-foreground">
            {t('auto.components.sidebar.AddRepoHostSelector.addRemoteServer', 'Add remote server')}
          </span>
          <span className="text-[11px] text-muted-foreground">
            {t(
              'auto.components.sidebar.AddRepoHostSelector.addRemoteServerDetail',
              'Orca on another computer, no SSH needed.'
            )}
          </span>
        </span>
      </DropdownMenuItem>
      {!wslHostsAcceptNewWork && wslHostsPausedNote ? (
        <p className="px-2.5 py-1.5 text-2xs text-muted-foreground">{wslHostsPausedNote}</p>
      ) : null}
      {wslHostsAcceptNewWork ? (
        <DropdownMenuItem onSelect={() => onSelect('wsl')}>
          <span className="flex flex-col items-start gap-0.5 py-0.5">
            <span className="text-xs font-medium text-foreground">
              {t('auto.components.sidebar.AddRepoHostSelector.addWslHost', 'Add WSL distro')}
            </span>
            <span className="text-[11px] text-muted-foreground">
              {t(
                'auto.components.sidebar.AddRepoHostSelector.addWslHostDetailNative',
                'Run an Orca server inside a WSL 2 distro.'
              )}
            </span>
          </span>
        </DropdownMenuItem>
      ) : null}
    </>
  )
}
