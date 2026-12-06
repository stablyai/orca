import { useState } from 'react'
import { Download, FolderOpen, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import type { AiMemoryExportFormat } from '../../../../shared/ai-memory/ai-memory-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  canPickAiMemoryPath,
  exportAiMemory,
  pickAiMemoryLocalPath
} from '@/runtime/ai-memory/ai-memory-client'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

type AiMemoryExportDialogProps = {
  target: RuntimeClientTarget
  open: boolean
  onOpenChange: (open: boolean) => void
  workspace: string
  project: string
}

const EXPORT_IDS: readonly { id: AiMemoryExportFormat; isFolder: boolean }[] = [
  { id: 'okf-archive', isFolder: false },
  { id: 'markdown-folder', isFolder: true },
  { id: 'backup-archive', isFolder: false }
]

export function AiMemoryExportDialog({
  target,
  open,
  onOpenChange,
  workspace,
  project
}: AiMemoryExportDialogProps): React.JSX.Element {
  const t = useTranslate()
  const [format, setFormat] = useState<AiMemoryExportFormat>('okf-archive')
  const [destinationPath, setDestinationPath] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const formatLabels: Record<AiMemoryExportFormat, string> = {
    'okf-archive': t('aiMemory.exportDialog.formatOkf', 'Portable OKF v0.2 bundle (.tar.gz)'),
    'markdown-folder': t('aiMemory.exportDialog.formatMarkdown', 'Markdown folder (.md files)'),
    'backup-archive': t('aiMemory.exportDialog.formatBackup', 'Full AI Memory backup (.tar.gz)')
  }

  const selectedOption = EXPORT_IDS.find((item) => item.id === format) ?? EXPORT_IDS[0]

  const canBrowse = canPickAiMemoryPath(target)

  const handleBrowse = async (): Promise<void> => {
    const defaultName =
      format === 'backup-archive' ? 'ai-memory-backup.tar.gz' : `${project}-okf.tar.gz`
    const picked = await pickAiMemoryLocalPath({
      mode: selectedOption.isFolder ? 'open-directory' : 'save-file',
      title: t('aiMemory.exportDialog.pickTitle', 'Choose export destination'),
      defaultPath: selectedOption.isFolder ? undefined : defaultName,
      filters: selectedOption.isFolder
        ? undefined
        : [{ name: 'Gzipped Tarball', extensions: ['tar.gz', 'tgz'] }]
    })
    if (picked) {
      setDestinationPath(picked)
    }
  }

  const handleExport = async (): Promise<void> => {
    if (!destinationPath.trim()) {
      toast.error(t('aiMemory.exportDialog.pathRequired', 'Choose a destination path first.'))
      return
    }
    setSubmitting(true)
    try {
      const result = await exportAiMemory(target, {
        workspace,
        project,
        format,
        destinationPath: destinationPath.trim()
      })
      if (result.ok) {
        toast.success(result.message)
        onOpenChange(false)
      } else {
        toast.error(result.message)
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
    setSubmitting(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <span className="inline-flex items-center gap-2">
              <Download className="size-4" />
              {t('aiMemory.exportDialog.title', 'Export memory')}
            </span>
          </DialogTitle>
          <DialogDescription>
            {t('aiMemory.exportDialog.description', 'Export memory from {{scope}}.', {
              scope: `${workspace}/${project}`
            })}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          <div className="space-y-1.5">
            <Label htmlFor="ai-memory-export-format">
              {t('aiMemory.exportDialog.format', 'Export format')}
            </Label>
            <select
              id="ai-memory-export-format"
              value={format}
              onChange={(event) => {
                const matched = EXPORT_IDS.find((item) => item.id === event.target.value)
                if (matched) {
                  setFormat(matched.id)
                }
              }}
              className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              {EXPORT_IDS.map((option) => (
                <option key={option.id} value={option.id}>
                  {formatLabels[option.id]}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="ai-memory-export-path">
              {t('aiMemory.exportDialog.destination', 'Destination path')}
            </Label>
            <div className="flex gap-2">
              <Input
                id="ai-memory-export-path"
                variant="code"
                value={destinationPath}
                onChange={(event) => setDestinationPath(event.target.value)}
                placeholder={
                  selectedOption.isFolder
                    ? t('aiMemory.exportDialog.folderPlaceholder', 'Choose destination folder')
                    : t('aiMemory.exportDialog.filePlaceholder', 'Choose archive file path')
                }
              />
              {canBrowse ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void handleBrowse()}
                >
                  <FolderOpen className="mr-1.5 size-3.5" />
                  {t('aiMemory.browse', 'Browse')}
                </Button>
              ) : null}
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button type="button" disabled={submitting} onClick={() => void handleExport()}>
            {submitting ? <Loader2 className="mr-1.5 size-4 animate-spin" /> : null}
            {t('aiMemory.exportDialog.confirm', 'Export')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
