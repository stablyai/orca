import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { WslHostSetAsideButton } from '@/components/wsl-host-set-aside/WslHostSetAsideButton'
import { wslFailureWithoutCommand } from '@/components/wsl-move/move-status/wsl-failure-reason'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { openWslHostsSetting } from '@/runtime/hosts/wsl/use-wsl-hosts-enabled'
import { wslHostStatusDetailMessage } from '@/runtime/hosts/wsl/wsl-host-failure-text'
import {
  getWslHostNotConnectedLabel,
  getWslHostServerFilesMissingLabel,
  getWslHostStatusLabel,
  getWslHostsTurnedOffLabel
} from '@/runtime/hosts/wsl/wsl-host-row-status'
import { openWslHostSetAsideDialog } from '@/runtime/hosts/wsl/wsl-host-set-aside'
import { getSetAsideNeededLabel } from '@/runtime/hosts/wsl/wsl-host-set-aside-copy'
import { startWslHostAndReloadProjects } from '@/runtime/hosts/wsl/wsl-host-user-start'
import type { SkillInstallHostBlock } from './use-skill-install-host-block'

/** The chosen WSL host can't take an install yet. Choosing it never boots the distro; a button does. */
export function SkillInstallHostBlockNotice({
  block,
  busy,
  onLeave
}: {
  block: SkillInstallHostBlock
  /** An install is running; leaving now would lose its progress and Cancel. */
  busy: boolean
  /** Closes the dialog, which would cover Settings. */
  onLeave: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { distro, environmentId, reason } = block
  const detail = blockDetail(block)
  const connectLabel = blockConnectLabel(block, t)
  return (
    <div className="flex min-h-7 flex-wrap items-center justify-between gap-x-3 gap-y-2 text-xs text-muted-foreground">
      <div className="min-w-0 flex-1 basis-48 wrap-anywhere" role="status">
        <p className="flex items-center gap-2">
          {reason === 'connecting' ? <Loader2 className="size-3 shrink-0 animate-spin" /> : null}
          {blockText(block, t)}
        </p>
        {detail ? <p className="line-clamp-3">{detail}</p> : null}
      </div>
      <div className="flex shrink-0 flex-wrap gap-2">
        {SETTINGS_REASONS.has(reason) ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={busy}
            onClick={() => {
              onLeave()
              openWslHostsSetting()
            }}
          >
            {t('wslMove.offline.openSettings', 'Open WSL hosts settings')}
          </Button>
        ) : null}
        {reason === 'leftover-server-files' ? (
          <WslHostSetAsideButton
            distro={distro}
            onClick={() => openWslHostSetAsideDialog({ environmentId, distro })}
          />
        ) : null}
        {connectLabel ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => void startWslHostAndReloadProjects(environmentId)}
          >
            {connectLabel}
          </Button>
        ) : null}
      </div>
    </div>
  )
}

const SETTINGS_REASONS = new Set<SkillInstallHostBlock['reason']>([
  'server-files-missing',
  'turned-off',
  'removal-pending',
  'failed',
  'unverifiable'
])

function blockText({ distro, reason, status }: SkillInstallHostBlock, t: Translate): string {
  switch (reason) {
    case 'server-files-missing':
      return getWslHostServerFilesMissingLabel(t)
    case 'turned-off':
      return getWslHostsTurnedOffLabel(t)
    case 'leftover-server-files':
      return getSetAsideNeededLabel(distro, t)
    case 'connecting':
      return t('components.native-chat.hostOutage.connecting', 'Connecting to {{distro}}…', {
        distro
      })
    case 'stopped':
      return t('components.native-chat.hostOutage.stopped', '{{distro}} is stopped', { distro })
    case 'failed':
      return t('components.native-chat.hostOutage.startFailedTitle', 'Couldn’t start {{distro}}', {
        distro
      })
    case 'removal-pending':
    case 'unverifiable':
      return `${distro} · ${getWslHostStatusLabel(status, t)}`
    case 'not-connected':
      return `${distro} · ${getWslHostNotConnectedLabel(t)}`
  }
}

function blockDetail({ reason, status }: SkillInstallHostBlock): string | null {
  const explains = reason === 'failed' || reason === 'unverifiable' || reason === 'removal-pending'
  const detail = explains && status ? wslHostStatusDetailMessage(status) : null
  return detail && wslFailureWithoutCommand(detail)
}

function blockConnectLabel({ distro, reason }: SkillInstallHostBlock, t: Translate): string | null {
  switch (reason) {
    case 'stopped':
      return t('components.native-chat.hostOutage.startDistro', 'Start {{distro}}', { distro })
    case 'failed':
    case 'unverifiable':
      return t('common.retry', 'Retry')
    case 'not-connected':
      return t('auto.components.settings.wslHosts.connect', 'Connect')
    case 'server-files-missing':
    case 'turned-off':
    case 'removal-pending':
    case 'leftover-server-files':
    case 'connecting':
      return null
  }
}
