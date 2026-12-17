import { RefreshCw } from 'lucide-react'
import type { BundledSkillUnsupportedReason } from '@/runtime/skills/bundled/runtime-bundled-skills-client'
import { Button } from '../../ui/button'
import { skillInstallResultLine } from './bundled-skill-setup-result-copy'
import {
  bundledSkillInstallNeedsAttention,
  type BundledSkillInstall
} from '@/hooks/skills/installation/use-bundled-skill-install'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { skillBackupPaths } from '../freshness/skill-backup-location'
import { SkillBackupPathLine } from '../freshness/SkillBackupPathLine'
import { SkillRefusalNotice } from '../freshness/SkillRefusalNotice'
import { bundledSkillRefusalNotices } from '../../../../../shared/skills/bundled/bundled-skill-backup-refusal'

export function BundledSkillInstallStatus(props: {
  install: { state: BundledSkillInstall['state']; retry: () => void | Promise<unknown> }
  buttonSize?: 'xs' | 'sm'
  className?: string
  attention?: { retry: () => void | Promise<unknown>; message?: string }
  unsupported?: BundledSkillUnsupportedReason
  retryDisabled?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const previewAttention =
    props.attention && (props.install.state.kind === 'idle' || props.install.state.kind === 'done')
  const state = props.unsupported
    ? { kind: 'unsupported' as const, reason: props.unsupported }
    : previewAttention
      ? {
          kind: 'failed' as const,
          message:
            props.attention?.message ??
            t('auto.components.skills.skillPlanOpCopy.needsAttention', 'Needs attention')
        }
      : props.install.state
  const retry = previewAttention ? props.attention?.retry : props.install.retry
  if (state.kind === 'idle' || state.kind === 'installing') {
    return null
  }
  if (state.kind === 'unsupported') {
    return (
      <p className={cn('text-xs leading-snug text-muted-foreground', props.className)}>
        {state.reason === 'connect-host'
          ? t(
              'auto.components.settings.BundledSkillInstallStatus.connectHost',
              'Connect to this SSH host to install its skills.'
            )
          : t(
              'auto.components.settings.BundledSkillInstallStatus.updateServer',
              'Update Orca on the server to install its skills.'
            )}
      </p>
    )
  }
  const problem = bundledSkillInstallNeedsAttention(state)
  const message =
    state.kind === 'failed' ? state.message : skillInstallResultLine(state.result, state.changes, t)
  // Why the run's state: an attention preview replaces the result line but not the backups it
  // made, nor the copies it left on another drive.
  const ran = props.install.state.kind === 'done' ? props.install.state : null
  const refusals = bundledSkillRefusalNotices(ran?.result)
  const backupPaths = ran ? skillBackupPaths(ran.result.skills.flatMap((skill) => skill.ops)) : []
  return (
    <div className={cn('flex flex-wrap items-baseline gap-2', props.className)}>
      <p
        className={cn(
          'min-w-0 flex-1 whitespace-pre-line text-xs leading-snug wrap-anywhere',
          problem ? 'text-destructive' : 'text-muted-foreground'
        )}
      >
        {message}
      </p>
      {problem ? (
        <Button
          type="button"
          variant="ghost"
          size={props.buttonSize ?? 'sm'}
          onClick={() => {
            void retry?.()
          }}
          disabled={props.retryDisabled}
        >
          <RefreshCw className="size-3.5" />
          {t('auto.components.settings.AgentSkillSetupPanel.retrySetup', 'Retry')}
        </Button>
      ) : null}
      {refusals.map((notice) => (
        <SkillRefusalNotice key={notice.path} notice={notice} className="basis-full" />
      ))}
      {backupPaths.map((path) => (
        <SkillBackupPathLine
          key={path}
          path={path}
          host={ran?.backupHost ?? { kind: 'local' }}
          className="basis-full"
        />
      ))}
    </div>
  )
}
