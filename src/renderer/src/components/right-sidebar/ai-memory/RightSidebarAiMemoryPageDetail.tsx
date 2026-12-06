import { useState } from 'react'
import { ArrowLeft, Edit3, Loader2, Pin, Save, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import type { AiMemoryPageDetail } from '../../../../../shared/ai-memory/ai-memory-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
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

type RightSidebarAiMemoryPageDetailProps = {
  target: RuntimeClientTarget
  workspace: string
  project: string
  page: AiMemoryPageDetail | null
  loading: boolean
  onBack: () => void
  onSelectRelated: (path: string) => void
  onSaved: (page: AiMemoryPageDetail) => void
  onDeleted: () => Promise<void> | void
}

export function RightSidebarAiMemoryPageDetail({
  target,
  workspace,
  project,
  page,
  loading,
  onBack,
  onSelectRelated,
  onSaved,
  onDeleted
}: RightSidebarAiMemoryPageDetailProps): React.JSX.Element {
  const t = useTranslate()
  const [editingPath, setEditingPath] = useState<string | null>(null)
  const [draftTitle, setDraftTitle] = useState('')
  const [draftContent, setDraftContent] = useState('')
  const [draftPinned, setDraftPinned] = useState(false)
  const [saving, setSaving] = useState(false)
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const editing = Boolean(page && editingPath === page.path)

  const handleStartEdit = (): void => {
    if (!page) {
      return
    }
    setDraftTitle(page.title)
    setDraftContent(page.rawMarkdown || page.content)
    setDraftPinned(Boolean(page.pinned))
    setEditingPath(page.path)
  }

  const handleSave = async (): Promise<void> => {
    if (!page) {
      return
    }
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
    if (!page) {
      return
    }
    setDeleting(true)
    try {
      await deleteAiMemoryPage(target, { workspace, project, path: page.path })
      toast.success(t('aiMemory.viewer.deleted', 'Memory page deleted.'))
      setDeleteDialogOpen(false)
      setEditingPath(null)
      await onDeleted()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
    setDeleting(false)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex items-center justify-between gap-1 border-b border-border px-2 py-1.5">
        <Button type="button" size="xs" variant="ghost" onClick={onBack}>
          <ArrowLeft className="mr-1 size-3" />
          {t('aiMemory.rightSidebar.backToPages', 'Pages')}
        </Button>

        {page ? (
          <div className="flex items-center gap-1">
            {editing ? (
              <>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => setEditingPath(null)}
                >
                  <X className="size-3" />
                </Button>
                <Button type="button" size="xs" disabled={saving} onClick={() => void handleSave()}>
                  {saving ? (
                    <Loader2 className="mr-1 size-3 animate-spin" />
                  ) : (
                    <Save className="mr-1 size-3" />
                  )}
                  {t('common.save', 'Save')}
                </Button>
              </>
            ) : (
              <>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  title={t('common.edit', 'Edit')}
                  onClick={handleStartEdit}
                >
                  <Edit3 className="size-3.5" />
                </Button>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  title={t('common.delete', 'Delete')}
                  onClick={() => setDeleteDialogOpen(true)}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </>
            )}
          </div>
        ) : null}
      </div>

      {loading ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" />
          {t('aiMemory.viewer.loadingPage', 'Loading page...')}
        </div>
      ) : !page ? (
        <div className="flex flex-1 items-center justify-center p-4 text-center text-xs text-muted-foreground">
          {t('aiMemory.rightSidebar.pageLoadFailed', 'Could not load memory page.')}
        </div>
      ) : (
        <div className="scrollbar-sleek min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-2.5">
          <div className="space-y-1.5">
            {editing ? (
              <Input value={draftTitle} onChange={(event) => setDraftTitle(event.target.value)} />
            ) : (
              <h3 className="text-sm font-medium leading-snug text-foreground break-words">
                {page.title}
              </h3>
            )}
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="outline">
                <span className="text-3xs">{page.kind}</span>
              </Badge>
              {page.pinned ? (
                <Badge variant="secondary">
                  <span className="inline-flex items-center gap-1 text-3xs">
                    <Pin className="size-2.5" />
                    {t('aiMemory.viewer.pinned', 'Pinned')}
                  </span>
                </Badge>
              ) : null}
            </div>
            <div className="truncate font-mono text-3xs text-muted-foreground" title={page.path}>
              {page.path}
            </div>
          </div>

          {editing ? (
            <div className="space-y-2.5">
              <label className="flex items-center justify-between rounded-md border border-border bg-muted/30 px-2.5 py-1.5 text-2xs text-foreground">
                <span>{t('aiMemory.viewer.pinned', 'Pinned')}</span>
                <Switch checked={draftPinned} onCheckedChange={setDraftPinned} />
              </label>
              <Textarea
                variant="code"
                value={draftContent}
                onChange={(event) => setDraftContent(event.target.value)}
                rows={14}
              />
            </div>
          ) : (
            <div className="space-y-3">
              <pre className="font-mono text-2xs leading-relaxed whitespace-pre-wrap break-words text-foreground">
                {page.content || page.rawMarkdown}
              </pre>
              {page.relatedPaths && page.relatedPaths.length > 0 ? (
                <div className="border-t border-border pt-2.5">
                  <div className="mb-1.5 text-3xs font-medium text-muted-foreground">
                    {t('aiMemory.viewer.relatedPages', 'Related pages')}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {page.relatedPaths.map((related) => (
                      <Button
                        key={related}
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => onSelectRelated(related)}
                      >
                        <span className="max-w-[200px] truncate font-mono text-3xs">{related}</span>
                      </Button>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          )}
        </div>
      )}

      {page ? (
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
      ) : null}
    </div>
  )
}
