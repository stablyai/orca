import { useState } from 'react'
import { FolderOpen, Loader2, Upload } from 'lucide-react'
import { toast } from 'sonner'
import type { AiMemoryImportFormat } from '../../../../shared/ai-memory/ai-memory-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  canPickAiMemoryPath,
  importAiMemory,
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
import { Switch } from '@/components/ui/switch'

type AiMemoryImportDialogProps = {
  target: RuntimeClientTarget
  open: boolean
  onOpenChange: (open: boolean) => void
  workspace: string
  project: string
  onImported: () => Promise<void> | void
}

const FORMAT_IDS: readonly { id: AiMemoryImportFormat; isFolder: boolean }[] = [
  { id: 'markdown-folder', isFolder: true },
  { id: 'okf-archive', isFolder: false },
  { id: 'backup-archive', isFolder: false },
  { id: 'claude-memory', isFolder: false },
  { id: 'omc-wiki', isFolder: true }
]

export function AiMemoryImportDialog({
  target,
  open,
  onOpenChange,
  workspace,
  project,
  onImported
}: AiMemoryImportDialogProps): React.JSX.Element {
  const t = useTranslate()
  const [format, setFormat] = useState<AiMemoryImportFormat>('markdown-folder')
  const [sourcePath, setSourcePath] = useState('')
  const [dryRun, setDryRun] = useState(false)
  const [pinned, setPinned] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [output, setOutput] = useState<string | null>(null)

  const formatLabels: Record<AiMemoryImportFormat, string> = {
    'markdown-folder': t('aiMemory.importDialog.formatMarkdown', 'Markdown folder (.md files)'),
    'okf-archive': t('aiMemory.importDialog.formatOkf', 'OKF v0.2 bundle (.tar.gz / folder)'),
    'backup-archive': t('aiMemory.importDialog.formatBackup', 'AI Memory backup (.tar.gz)'),
    'claude-memory': t('aiMemory.importDialog.formatClaude', 'Claude Memory (memory.jsonl)'),
    'omc-wiki': t('aiMemory.importDialog.formatOmc', 'OMC Karpathy Wiki folder')
  }

  const selectedOption = FORMAT_IDS.find((item) => item.id === format) ?? FORMAT_IDS[0]

  const canBrowse = canPickAiMemoryPath(target)

  const handleBrowse = async (): Promise<void> => {
    const picked = await pickAiMemoryLocalPath({
      mode: selectedOption.isFolder ? 'open-directory' : 'open-file',
      title: t('aiMemory.importDialog.pickTitle', 'Select import source')
    })
    if (picked) {
      setSourcePath(picked)
    }
  }

  const handleImport = async (): Promise<void> => {
    if (!sourcePath.trim()) {
      toast.error(t('aiMemory.importDialog.pathRequired', 'Choose a source file or folder first.'))
      return
    }
    setSubmitting(true)
    setOutput(null)
    try {
      const result = await importAiMemory(target, {
        workspace,
        project,
        format,
        sourcePath: sourcePath.trim(),
        dryRun,
        pinned
      })
      setOutput(result.output ?? result.message)
      if (result.ok) {
        toast.success(result.message)
        if (!dryRun) {
          await onImported()
          onOpenChange(false)
        }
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
              <Upload className="size-4" />
              {t('aiMemory.importDialog.title', 'Import memory')}
            </span>
          </DialogTitle>
          <DialogDescription>
            {t('aiMemory.importDialog.description', 'Import pages or backups into {{scope}}.', {
              scope: `${workspace}/${project}`
            })}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          <div className="space-y-1.5">
            <Label htmlFor="ai-memory-import-format">
              {t('aiMemory.importDialog.format', 'Source format')}
            </Label>
            <select
              id="ai-memory-import-format"
              value={format}
              onChange={(event) => {
                const matched = FORMAT_IDS.find((item) => item.id === event.target.value)
                if (matched) {
                  setFormat(matched.id)
                  setOutput(null)
                }
              }}
              className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              {FORMAT_IDS.map((option) => (
                <option key={option.id} value={option.id}>
                  {formatLabels[option.id]}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="ai-memory-import-path">
              {t('aiMemory.importDialog.sourcePath', 'Source path')}
            </Label>
            <div className="flex gap-2">
              <Input
                id="ai-memory-import-path"
                variant="code"
                value={sourcePath}
                onChange={(event) => setSourcePath(event.target.value)}
                placeholder={
                  selectedOption.isFolder
                    ? t('aiMemory.importDialog.folderPlaceholder', 'Choose folder path')
                    : t('aiMemory.importDialog.filePlaceholder', 'Choose file path')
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

          <div className="grid grid-cols-2 gap-3">
            <div className="flex items-center justify-between rounded-lg border border-border bg-muted/30 px-3 py-2">
              <span className="text-xs font-medium text-foreground">
                {t('aiMemory.importDialog.dryRun', 'Dry run')}
              </span>
              <Switch checked={dryRun} onCheckedChange={setDryRun} />
            </div>
            <div className="flex items-center justify-between rounded-lg border border-border bg-muted/30 px-3 py-2">
              <span className="text-xs font-medium text-foreground">
                {t('aiMemory.importDialog.pinImported', 'Pin imported pages')}
              </span>
              <Switch checked={pinned} onCheckedChange={setPinned} />
            </div>
          </div>

          {output ? (
            <pre className="scrollbar-sleek max-h-36 overflow-auto rounded-md border border-border bg-muted/40 p-2.5 font-mono text-2xs whitespace-pre-wrap text-muted-foreground">
              {output}
            </pre>
          ) : null}
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button type="button" disabled={submitting} onClick={() => void handleImport()}>
            {submitting ? <Loader2 className="mr-1.5 size-4 animate-spin" /> : null}
            {dryRun
              ? t('aiMemory.importDialog.preview', 'Preview import')
              : t('aiMemory.importDialog.confirm', 'Import')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
