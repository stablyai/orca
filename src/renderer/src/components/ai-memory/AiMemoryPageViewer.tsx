import { useState } from 'react'
import { Edit3, FileText, Loader2, Pin, Save, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import type { AiMemoryPageDetail } from '../../../../shared/ai-memory/ai-memory-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { deleteAiMemoryPage, writeAiMemoryPage } from '@/runtime/ai-memory/ai-memory-client'
import { useTranslate } from '@/i18n/use-translate'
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
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'

type AiMemoryPageViewerProps = {
  target: RuntimeClientTarget
  workspace: string
  project: string
  page: AiMemoryPageDetail | null
  loading: boolean
  onSelectRelated: (path: string) => void
  onSaved: (page: AiMemoryPageDetail) => void
  onDeleted: (path: string) => Promise<void> | void
}

export function AiMemoryPageViewer({
  target,
  workspace,
  project,
  page,
  loading,
  onSelectRelated,
  onSaved,
  onDeleted
}: AiMemoryPageViewerProps): React.JSX.Element {
  const t = useTranslate()
  const [editingPath, setEditingPath] = useState<string | null>(null)
  const [draftTitle, setDraftTitle] = useState('')
  const [draftContent, setDraftContent] = useState('')
  const [draftPinned, setDraftPinned] = useState(false)
  const [saving, setSaving] = useState(false)
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        {t('aiMemory.viewer.loadingPage', 'Loading page...')}
      </div>
    )
  }

  if (!page) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center text-muted-foreground">
        <FileText className="size-8 opacity-40" />
        <p className="text-sm font-medium text-foreground">
          {t('aiMemory.viewer.emptyTitle', 'Select a memory page')}
        </p>
        <p className="max-w-sm text-xs">
          {t(
            'aiMemory.viewer.emptyDescription',
            'Choose any page from the project tree on the left, search across memories, or create a new durable page.'
          )}
        </p>
      </div>
    )
  }

  const editing = editingPath === page.path

  const handleStartEdit = (): void => {
    setDraftTitle(page.title)
    setDraftContent(page.rawMarkdown || page.content)
    setDraftPinned(Boolean(page.pinned))
    setEditingPath(page.path)
  }

  const handleSave = async (): Promise<void> => {
    setSaving(true)
    try {
      const updated = await writeAiMemoryPage(target, {
        workspace,
        project,
        path: page.path,
        title: draftTitle.trim() || page.title,
        kind: page.kind,
        content: draftContent,
        pinned: draftPinned
      })
      onSaved(updated)
      setEditingPath(null)
      toast.success(t('aiMemory.viewer.saved', 'Memory page saved.'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
    setSaving(false)
  }

  const handleDelete = async (): Promise<void> => {
    setDeleting(true)
    try {
      await deleteAiMemoryPage(target, { workspace, project, path: page.path })
      toast.success(t('aiMemory.viewer.deleted', 'Memory page deleted.'))
      setDeleteDialogOpen(false)
      setEditingPath(null)
      await onDeleted(page.path)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
    setDeleting(false)
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex items-start justify-between gap-4 border-b border-border px-6 py-4">
        <div className="min-w-0 space-y-1">
          {editing ? (
            <Input
              variant="heading"
              value={draftTitle}
              onChange={(event) => setDraftTitle(event.target.value)}
              className="h-8 max-w-md"
            />
          ) : (
            <h2 className="truncate text-base font-medium text-foreground">{page.title}</h2>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-2xs text-muted-foreground">{page.path}</span>
            <Badge variant="outline">{page.kind}</Badge>
            {page.pinned ? (
              <Badge variant="secondary">
                <span className="inline-flex items-center gap-1">
                  <Pin className="size-2.5" />
                  {t('aiMemory.viewer.pinned', 'Pinned')}
                </span>
              </Badge>
            ) : null}
            {page.updatedAt ? (
              <span className="text-3xs text-muted-foreground">{page.updatedAt}</span>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {editing ? (
            <>
              <label className="mr-2 flex items-center gap-1.5 text-2xs text-muted-foreground">
                <span>{t('aiMemory.viewer.pinned', 'Pinned')}</span>
                <Switch checked={draftPinned} onCheckedChange={setDraftPinned} />
              </label>
              <Button type="button" size="sm" variant="ghost" onClick={() => setEditingPath(null)}>
                <X className="mr-1 size-3.5" />
                {t('common.cancel', 'Cancel')}
              </Button>
              <Button type="button" size="sm" disabled={saving} onClick={() => void handleSave()}>
                {saving ? (
                  <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                ) : (
                  <Save className="mr-1.5 size-3.5" />
                )}
                {t('common.save', 'Save')}
              </Button>
            </>
          ) : (
            <>
              <Button type="button" size="sm" variant="outline" onClick={handleStartEdit}>
                <Edit3 className="mr-1.5 size-3.5" />
                {t('common.edit', 'Edit')}
              </Button>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                title={t('common.delete', 'Delete')}
                onClick={() => setDeleteDialogOpen(true)}
              >
                <Trash2 className="size-3.5" />
              </Button>
            </>
          )}
        </div>
      </div>

      <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto px-6 py-5">
        {editing ? (
          <Textarea
            variant="code"
            value={draftContent}
            onChange={(event) => setDraftContent(event.target.value)}
            className="min-h-[420px] w-full resize-y"
          />
        ) : (
          <div className="space-y-4">
            <pre className="font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground">
              {page.content || page.rawMarkdown}
            </pre>

            {page.relatedPaths && page.relatedPaths.length > 0 ? (
              <div className="border-t border-border pt-4">
                <div className="mb-2 text-2xs font-medium text-muted-foreground">
                  {t('aiMemory.viewer.relatedPages', 'Related pages')}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {page.relatedPaths.map((related) => (
                    <Button
                      key={related}
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => onSelectRelated(related)}
                    >
                      <span className="font-mono text-3xs">{related}</span>
                    </Button>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        )}
      </div>

      <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <DialogContent surface="security" className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('aiMemory.viewer.deleteTitle', 'Delete memory page?')}</DialogTitle>
            <DialogDescription>
              {t('aiMemory.viewer.deleteDescription', 'This removes {{path}} from {{scope}}.', {
                path: page.path,
                scope: `${workspace}/${project}`
              })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setDeleteDialogOpen(false)}>
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deleting}
              onClick={() => void handleDelete()}
            >
              {deleting ? <Loader2 className="mr-1.5 size-4 animate-spin" /> : null}
              {t('common.delete', 'Delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
