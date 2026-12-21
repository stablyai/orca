import { useRef } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogHeader,
  DialogFooter
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { formatFileSize } from '../../../../../../shared/text/format-bytes'
import { enqueueFiles, removeTerminalUpload, useTerminalUploads } from './terminal-uploads'

export default function TerminalUploadsDialog(): React.JSX.Element | null {
  const t = useTranslate()
  const { host, open, rows } = useTerminalUploads()
  const picker = useRef<HTMLInputElement>(null)
  if (!open || !host?.isCurrent()) {
    return null
  }
  const paths = rows.flatMap((row) => (row.stored ? [row.stored.path] : []))
  async function copy(value: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(value)
      toast.success(t('terminalUploads.copied', 'Copied to clipboard'))
    } catch {
      toast.error(t('terminalUploads.manual', 'Select and copy the path manually.'))
    }
  }
  return (
    <Dialog open onOpenChange={(value) => useTerminalUploads.setState({ open: value })}>
      <DialogContent
        scrollable
        className="sm:max-w-xl"
        onPaste={(event) => {
          const files = Array.from(event.clipboardData.files)
          if (files.length) {
            event.preventDefault()
            enqueueFiles(files)
          }
        }}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault()
          event.stopPropagation()
          enqueueFiles(Array.from(event.dataTransfer.files))
        }}
      >
        <DialogHeader>
          <DialogTitle>{t('terminalUploads.title', 'Temporary files')}</DialogTitle>
          <DialogDescription>
            {t(
              'terminalUploads.help',
              'Drop or paste files here. Files on the paired server expire after 24 hours. Up to 50 MB each.'
            )}
          </DialogDescription>
        </DialogHeader>
        <input
          hidden
          type="file"
          multiple
          ref={picker}
          onChange={(event) => {
            enqueueFiles(Array.from(event.currentTarget.files ?? []))
            event.currentTarget.value = ''
          }}
        />
        <Button variant="outline" onClick={() => picker.current?.click()}>
          {t('terminalUploads.choose', 'Choose files')}
        </Button>
        {rows.length > 0 && (
          <ul className="divide-y divide-border">
            {rows.map((row) => {
              const stored = row.stored
              return (
                <li key={row.key} className="space-y-2 py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-sm" title={row.name}>
                      {row.name}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {formatFileSize(row.size)}
                    </span>
                    {stored && (
                      <Button size="sm" variant="outline" onClick={() => void copy(stored.path)}>
                        {t('terminalUploads.copy', 'Copy path')}
                      </Button>
                    )}
                    {stored || row.error ? (
                      <Button
                        variant="ghost-destructive"
                        size="sm"
                        onClick={() => void removeTerminalUpload(row)}
                      >
                        {stored
                          ? t('terminalUploads.delete', 'Delete')
                          : t('terminalUploads.dismiss', 'Dismiss')}
                      </Button>
                    ) : (
                      <span>{row.progress}%</span>
                    )}
                  </div>
                  {stored && (
                    <code
                      dir="ltr"
                      className="block select-text break-all rounded-md bg-muted p-2 text-xs"
                    >
                      {stored.path}
                    </code>
                  )}
                  {row.error && (
                    <p role="alert" className="text-sm text-destructive">
                      {row.error}
                    </p>
                  )}
                </li>
              )
            })}
          </ul>
        )}
        <DialogFooter>
          <Button
            variant="outline"
            disabled={!paths.length}
            onClick={() => void copy(paths.join('\n'))}
          >
            {t('terminalUploads.all', 'Copy all paths')}
          </Button>
          <Button onClick={() => useTerminalUploads.setState({ open: false })}>
            {t('terminalUploads.close', 'Close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
