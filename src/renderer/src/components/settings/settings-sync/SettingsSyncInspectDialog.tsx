import { Check, Copy } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import {
  SETTINGS_SYNC_CATEGORIES,
  type SettingsSyncInspectResult
} from '../../../../../shared/settings-sync/settings-sync-types'
import { formatSyncBytes, getSyncCategoryLabel } from './settings-sync-format'

export function SettingsSyncInspectDialog({
  open,
  onOpenChange,
  loading,
  data
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  loading: boolean
  data: SettingsSyncInspectResult | null
}): React.JSX.Element {
  const t = useTranslate()
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current)
      }
    }
  }, [])

  const jsonText = data ? JSON.stringify(data.payload, null, 2) : ''

  const handleCopy = (): void => {
    if (!jsonText) {
      return
    }
    void navigator.clipboard
      .writeText(jsonText)
      .then(() => {
        setCopied(true)
        if (copyTimerRef.current) {
          clearTimeout(copyTimerRef.current)
        }
        copyTimerRef.current = setTimeout(() => {
          copyTimerRef.current = null
          setCopied(false)
        }, 1800)
      })
      .catch(() => {
        toast.error(t('settings.settingsSync.inspect.copyFailed', 'Could not copy to clipboard'))
      })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="review" scrollable>
        <DialogHeader>
          <DialogTitle>
            {t('settings.settingsSync.inspect.title', 'Inspect synced data')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'settings.settingsSync.inspect.description',
              'This is the exact portable JSON snapshot from this computer that Orca uploads to Orca Cloud. Paths, secrets, accounts, and permissions are never included.'
            )}
          </DialogDescription>
        </DialogHeader>

        {loading || !data ? (
          <div className="flex items-center gap-2 py-8 text-xs text-muted-foreground">
            <LoadingSpinner className="size-4" />
            {t('settings.settingsSync.inspect.loading', 'Preparing preview…')}
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3.5 py-2.5 text-xs">
              <span className="font-medium text-foreground">
                {t(
                  'settings.settingsSync.inspect.sizeSummary',
                  '{{used}} of {{max}} used · {{keys}} synced fields',
                  {
                    used: formatSyncBytes(data.byteSize),
                    max: formatSyncBytes(data.maxBytes),
                    keys: data.keyCount
                  }
                )}
              </span>
              <div className="flex flex-wrap gap-1.5">
                {SETTINGS_SYNC_CATEGORIES.map((cat) => (
                  <Badge key={cat} variant="compactMuted">
                    {getSyncCategoryLabel(cat, t)}: {formatSyncBytes(data.byCategoryBytes[cat])}
                  </Badge>
                ))}
              </div>
            </div>

            <pre className="scrollbar-sleek max-h-80 overflow-auto rounded-lg border border-border bg-muted/20 p-3 font-mono text-2xs leading-5 text-foreground">
              {jsonText}
            </pre>
          </div>
        )}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!jsonText}
            onClick={handleCopy}
          >
            {copied ? (
              <Check aria-hidden="true" className="size-3.5" />
            ) : (
              <Copy aria-hidden="true" className="size-3.5" />
            )}
            {copied
              ? t('common.copied', 'Copied')
              : t('settings.settingsSync.inspect.copyJson', 'Copy JSON')}
          </Button>
          <Button type="button" size="sm" onClick={() => onOpenChange(false)}>
            {t('common.done', 'Done')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
