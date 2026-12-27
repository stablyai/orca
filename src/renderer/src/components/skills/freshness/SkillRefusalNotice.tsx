import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import type { BundledSkillRefusalNotice } from '../../../../../shared/skills/bundled/bundled-skill-backup-refusal'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { copyPathText } from '@/lib/clipboard/copy-path-text'
import { skillRefusalLines } from './skill-backup-refusal-copy'

/**
 * A copy Orca left on another drive instead of backing it up: why, the full host path with a
 * keyboard-reachable Copy path, then what to do next.
 */
export function SkillRefusalNotice({
  notice,
  className
}: {
  notice: BundledSkillRefusalNotice
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const lines = skillRefusalLines(notice, t)
  return (
    <div
      data-backup-refusal={notice.source}
      className={cn('flex min-w-0 flex-col gap-0.5 text-xs', className)}
    >
      <span className="text-foreground">{lines.reason}</span>
      <div className="flex min-w-0 items-start gap-1.5">
        <span className="min-w-0 flex-1 select-text font-mono text-2xs leading-5 text-foreground [overflow-wrap:anywhere]">
          {lines.path}
        </span>
        <CopyTextButton
          showLabel
          text={lines.path}
          writeText={copyPathText}
          label={t('auto.components.skills.SkillRow.copyPath', 'Copy path')}
          aria-label={t(
            'auto.components.skills.skillBackupRefusal.copyPathFor',
            'Copy path for {{value0}}',
            {
              value0: notice.skill
            }
          )}
          className="shrink-0"
        />
      </div>
      <span className="text-muted-foreground">{lines.next}</span>
    </div>
  )
}
