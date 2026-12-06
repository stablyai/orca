import { useState } from 'react'
import { FilePlus2, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { writeAiMemoryPage } from '@/runtime/ai-memory/ai-memory-client'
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
import { Textarea } from '@/components/ui/textarea'

type AiMemoryCreatePageDialogProps = {
  target: RuntimeClientTarget
  open: boolean
  onOpenChange: (open: boolean) => void
  workspace: string
  project: string
  existingPaths?: readonly string[]
  onCreated: (pagePath: string) => Promise<void> | void
}

const PAGE_KINDS = [
  'decisions',
  'gotchas',
  'procedures',
  'concepts',
  'notes',
  'runbooks',
  '_rules'
] as const

function slugifyTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export function AiMemoryCreatePageDialog({
  target,
  open,
  onOpenChange,
  workspace,
  project,
  existingPaths,
  onCreated
}: AiMemoryCreatePageDialogProps): React.JSX.Element {
  const t = useTranslate()
  const [kind, setKind] = useState<string>('notes')
  const [title, setTitle] = useState('')
  const [customPath, setCustomPath] = useState('')
  const [content, setContent] = useState('')
  const [pinned, setPinned] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  const computedPath = customPath.trim() || `${kind}/${slugifyTitle(title) || 'untitled'}.md`

  const handleCreate = async (): Promise<void> => {
    if (!title.trim()) {
      toast.error(t('aiMemory.createDialog.titleRequired', 'Enter a page title.'))
      return
    }
    const normalizedPath = computedPath.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()
    if (
      existingPaths?.some(
        (existing) =>
          existing.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase() === normalizedPath
      )
    ) {
      toast.error(
        t(
          'aiMemory.createDialog.pathExists',
          'A page already exists at {{path}}. Choose a different wiki path.',
          { path: computedPath }
        )
      )
      return
    }
    setSubmitting(true)
    try {
      const saved = await writeAiMemoryPage(target, {
        workspace,
        project,
        path: computedPath,
        title: title.trim(),
        kind,
        content: content || `# ${title.trim()}\n`,
        pinned
      })
      toast.success(t('aiMemory.createDialog.created', 'Memory page created.'))
      setTitle('')
      setCustomPath('')
      setContent('')
      setPinned(false)
      await onCreated(saved.path)
      onOpenChange(false)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
    setSubmitting(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            <span className="inline-flex items-center gap-2">
              <FilePlus2 className="size-4" />
              {t('aiMemory.createDialog.title', 'New memory page')}
            </span>
          </DialogTitle>
          <DialogDescription>
            {t('aiMemory.createDialog.description', 'Create a durable wiki page in {{scope}}.', {
              scope: `${workspace}/${project}`
            })}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3.5 py-2">
          <div className="grid grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="ai-memory-page-kind">
                {t('aiMemory.createDialog.kind', 'Category')}
              </Label>
              <select
                id="ai-memory-page-kind"
                value={kind}
                onChange={(event) => setKind(event.target.value)}
                className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                {PAGE_KINDS.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </div>
            <div className="col-span-2 space-y-1.5">
              <Label htmlFor="ai-memory-page-title">
                {t('aiMemory.createDialog.pageTitle', 'Title')}
              </Label>
              <Input
                id="ai-memory-page-title"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder={t('aiMemory.createDialog.titlePlaceholder', 'Architecture decision')}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="ai-memory-page-path">
              {t('aiMemory.createDialog.path', 'Wiki path')}
            </Label>
            <Input
              id="ai-memory-page-path"
              variant="code"
              value={customPath}
              onChange={(event) => setCustomPath(event.target.value)}
              placeholder={computedPath}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="ai-memory-page-content">
              {t('aiMemory.createDialog.content', 'Markdown content')}
            </Label>
            <Textarea
              id="ai-memory-page-content"
              variant="code"
              value={content}
              onChange={(event) => setContent(event.target.value)}
              rows={8}
              placeholder={t(
                'aiMemory.createDialog.contentPlaceholder',
                'Write durable project knowledge, decisions, or gotchas...'
              )}
            />
          </div>

          <div className="flex items-center justify-between rounded-lg border border-border bg-muted/30 px-3 py-2">
            <span className="text-xs font-medium text-foreground">
              {t('aiMemory.createDialog.pin', 'Pin page for high-priority recall')}
            </span>
            <Switch checked={pinned} onCheckedChange={setPinned} />
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button type="button" disabled={submitting} onClick={() => void handleCreate()}>
            {submitting ? <Loader2 className="mr-1.5 size-4 animate-spin" /> : null}
            {t('aiMemory.createDialog.confirm', 'Create page')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
