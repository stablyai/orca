import React from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import type {
  GlobalRulesConflictResolution,
  GlobalRulesTargetState
} from '../../../../../shared/global-rules/global-rules-types'

export function GlobalRulesConflictDialog({
  target,
  canonicalDisplayPath,
  backupDisplayPath,
  busy,
  onClose,
  onResolve
}: {
  target: GlobalRulesTargetState | null
  canonicalDisplayPath: string
  backupDisplayPath: string
  busy: boolean
  onClose: () => void
  onResolve: (resolution: Exclude<GlobalRulesConflictResolution, 'refuse'>) => void
}): React.JSX.Element {
  const t = useTranslate()

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open && !busy) {
          onClose()
        }
      }}
    >
      <DialogContent busy={busy} initialFocus="cancel" size="form">
        <DialogHeader>
          <DialogTitle>
            {t('settings.globalRules.conflict.title', 'Existing rules file for {{agent}}', {
              agent: target?.displayName ?? ''
            })}
          </DialogTitle>
          <DialogDescription>
            {t(
              'settings.globalRules.conflict.description',
              '{{targetPath}} already exists and is not linked to {{canonicalPath}}. A backup copy will be saved in {{backupPath}} before linking.',
              {
                targetPath: target?.displayPath ?? '',
                canonicalPath: canonicalDisplayPath,
                backupPath: backupDisplayPath
              }
            )}
          </DialogDescription>
        </DialogHeader>

        {target?.conflictPreview !== undefined ? (
          <div className="space-y-1.5">
            <div className="text-2xs font-medium text-muted-foreground">
              {t('settings.globalRules.conflict.previewLabel', 'Current file preview')}
            </div>
            <pre className="max-h-40 overflow-auto rounded-md border border-border bg-muted/40 p-3 font-mono text-xs whitespace-pre-wrap break-words text-foreground scrollbar-sleek">
              {target.conflictPreview ||
                t('settings.globalRules.conflict.emptyPreview', '(empty file)')}
            </pre>
          </div>
        ) : null}

        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {t('settings.globalRules.conflict.cancel', 'Cancel')}
          </Button>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => onResolve('backup-and-replace')}
          >
            {t('settings.globalRules.conflict.backupReplace', 'Backup and replace')}
          </Button>
          <Button disabled={busy} onClick={() => onResolve('import-and-replace')}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : null}
            {t('settings.globalRules.conflict.importLink', 'Import and link')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
