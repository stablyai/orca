import { Copy, FolderOpen } from 'lucide-react'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { revealInFileManager } from '@/lib/files/os-open/reveal-in-file-manager'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { copySkillClipboardText } from '../skill-clipboard'
import type { SkillBackupHost } from './skill-backup-location'

/** The exact backup a run created; this computer can show it, a remote host's path can be copied. */
export function SkillBackupPathLine({
  path,
  host,
  className
}: {
  path: string
  host: SkillBackupHost
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const copyPath = async (): Promise<void> => {
    await copySkillClipboardText({
      text: path,
      successMessage: t('auto.components.skills.SkillRow.pathCopied', 'Path copied'),
      failureMessage: t(
        'auto.components.skills.skillBackupRefusal.copyFailed',
        "Couldn't copy the path."
      )
    })
  }
  return (
    <div className={cn('flex min-w-0 flex-col gap-0.5 text-xs text-muted-foreground', className)}>
      {/* Why the action sits on the label line: beside the path it squeezes a long-locale path to a narrow column. */}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-1.5">
        <span className="min-w-0">
          {host.kind === 'remote'
            ? t(
                'auto.components.skills.SkillBackupPathLine.movedToOnHost',
                'Old copy moved to {{host}}:',
                { host: host.name }
              )
            : t('auto.components.skills.SkillBackupPathLine.movedTo', 'Old copy moved to:')}
        </span>
        {host.kind === 'local' ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="shrink-0"
            onClick={() => void revealInFileManager(path, LOCAL_EXECUTION_HOST_ID)}
          >
            <FolderOpen className="size-3" />
            {t('auto.components.skills.SkillBackupPathLine.showFolder', 'Show folder')}
          </Button>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="shrink-0"
            onClick={() => void copyPath()}
          >
            <Copy className="size-3" />
            {t('auto.components.skills.SkillRow.copyPath', 'Copy path')}
          </Button>
        )}
      </div>
      <span className="min-w-0 select-text font-mono text-2xs leading-5 text-foreground [overflow-wrap:anywhere]">
        {path}
      </span>
    </div>
  )
}
