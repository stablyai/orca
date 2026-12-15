import React, { useState } from 'react'
import { Archive, Check, RotateCcw, Trash2 } from 'lucide-react'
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
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { toast } from 'sonner'
import type { Bot } from '../../../../../shared/bot-types'
import {
  sanitizeCustomBotGroupsConfig,
  type CustomBotGroupsConfig,
  type CustomBotProject
} from '../../../../../shared/bots/custom-bot-groups'
import { hasBotToken, makeCustomGroupId, toggleBotToken } from './custom-group-dialog-utils'

export function BotProjectDialog({
  open,
  project,
  config,
  bots,
  onClose,
  onSave
}: {
  open: boolean
  project?: CustomBotProject
  config: CustomBotGroupsConfig
  bots: readonly Bot[]
  onClose: () => void
  onSave: (next: CustomBotGroupsConfig, action: 'saved' | 'deleted') => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const isEditing = project !== undefined
  const [name, setName] = useState(project?.name ?? '')
  const [note, setNote] = useState(project?.note ?? '')
  const [archived, setArchived] = useState(project?.archived ?? false)
  const [selectedBotIds, setSelectedBotIds] = useState<string[]>(() =>
    project ? [...project.botIds] : []
  )
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [saving, setSaving] = useState(false)

  const trimmedName = name.trim()

  const handleToggleMember = (bot: Bot): void => {
    setSelectedBotIds((prev) => toggleBotToken(prev, bot))
  }

  const handleSubmit = async (event?: React.FormEvent): Promise<void> => {
    event?.preventDefault()
    if (!trimmedName || saving) {
      return
    }
    setSaving(true)
    try {
      const base = sanitizeCustomBotGroupsConfig(config)
      const targetId = project?.id ?? makeCustomGroupId('proj')
      const nextProject: CustomBotProject = {
        id: targetId,
        name: trimmedName.slice(0, 60),
        note: note.trim().slice(0, 160),
        archived,
        botIds: selectedBotIds,
        collapsed: project?.collapsed ?? false
      }

      const nextProjects = isEditing
        ? base.projects.map((item) => (item.id === targetId ? nextProject : item))
        : [...base.projects, nextProject]

      await onSave({ ...base, projects: nextProjects }, 'saved')
      toast.success(
        isEditing
          ? t('bots.customGroups.project.updatedToast', 'Project updated')
          : t('bots.customGroups.project.createdToast', 'Project created')
      )
      onClose()
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : t('bots.customGroups.project.saveFailed', 'Failed to save project')
      )
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async (): Promise<void> => {
    if (!project || saving) {
      return
    }
    if (!confirmDelete) {
      setConfirmDelete(true)
      return
    }
    setSaving(true)
    try {
      const base = sanitizeCustomBotGroupsConfig(config)
      const nextProjects = base.projects.filter((item) => item.id !== project.id)
      await onSave({ ...base, projects: nextProjects }, 'deleted')
      toast.success(t('bots.customGroups.project.deletedToast', 'Project deleted'))
      onClose()
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : t('bots.customGroups.project.deleteFailed', 'Failed to delete project')
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => (!nextOpen ? onClose() : undefined)}>
      <DialogContent className="max-w-md gap-4">
        <DialogHeader>
          <DialogTitle>
            {isEditing
              ? t('bots.customGroups.project.editTitle', 'Edit project')
              : t('bots.customGroups.project.createTitle', 'New project')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'bots.customGroups.project.description',
              'Name the project and pick participating bots. A bot can belong to multiple projects.'
            )}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="custom-project-name" className="text-xs">
              {t('bots.customGroups.project.nameLabel', 'Project name')}
            </Label>
            <Input
              id="custom-project-name"
              autoFocus
              value={name}
              onChange={(event) => setName(event.target.value.slice(0, 60))}
              placeholder={t(
                'bots.customGroups.project.namePlaceholder',
                'e.g. Q3 Launch, Platform Migration...'
              )}
              className="h-8 text-xs"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="custom-project-note" className="text-xs">
              {t('bots.customGroups.project.noteLabel', 'Note (optional)')}
            </Label>
            <Input
              id="custom-project-note"
              value={note}
              onChange={(event) => setNote(event.target.value.slice(0, 160))}
              placeholder={t(
                'bots.customGroups.project.notePlaceholder',
                'Short summary of scope or goals...'
              )}
              className="h-8 text-xs"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium">
                {t('bots.customGroups.project.membersLabel', 'Select members')}
              </span>
              <span className="text-[11px] text-muted-foreground">
                {t('bots.customGroups.common.selectedCount', '{{count}} selected', {
                  count: selectedBotIds.length
                })}
              </span>
            </div>
            <div className="scrollbar-sleek flex max-h-52 flex-col gap-1 overflow-y-auto rounded-md border border-border p-1.5">
              {bots.length === 0 ? (
                <div className="py-6 text-center text-xs text-muted-foreground">
                  {t('bots.customGroups.common.noBots', 'No bots available')}
                </div>
              ) : (
                bots.map((bot) => {
                  const checked = hasBotToken(selectedBotIds, bot)
                  return (
                    <button
                      key={bot.id}
                      type="button"
                      aria-pressed={checked}
                      onClick={() => handleToggleMember(bot)}
                      className={cn(
                        'flex items-center justify-between rounded-md px-2 py-1.5 text-left text-xs transition-colors',
                        checked ? 'bg-accent text-foreground' : 'hover:bg-accent/50'
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span
                          className={cn(
                            'flex size-4 shrink-0 items-center justify-center rounded border',
                            checked
                              ? 'border-primary bg-primary text-primary-foreground'
                              : 'border-border'
                          )}
                        >
                          {checked ? <Check className="size-3" /> : null}
                        </span>
                        <span className="truncate font-medium">{bot.name}</span>
                      </span>
                    </button>
                  )
                })
              )}
            </div>
          </div>

          <DialogFooter className="flex items-center justify-between gap-2 pt-1 sm:justify-between">
            <div className="flex items-center gap-1">
              {isEditing ? (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={saving}
                    onClick={() => setArchived((prev) => !prev)}
                  >
                    {archived ? (
                      <>
                        <RotateCcw className="mr-1 size-3.5" />
                        {t('bots.customGroups.project.restoreAction', 'Restore')}
                      </>
                    ) : (
                      <>
                        <Archive className="mr-1 size-3.5" />
                        {t('bots.customGroups.project.archiveAction', 'Archive')}
                      </>
                    )}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={confirmDelete ? 'destructive' : 'ghost'}
                    disabled={saving}
                    onClick={() => void handleDelete()}
                  >
                    <Trash2 className="mr-1 size-3.5" />
                    {confirmDelete
                      ? t('bots.customGroups.common.confirmDelete', 'Confirm delete')
                      : t('bots.customGroups.project.deleteAction', 'Delete')}
                  </Button>
                </>
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={onClose}>
                {t('bots.customGroups.common.cancel', 'Cancel')}
              </Button>
              <Button type="submit" size="sm" disabled={!trimmedName || saving}>
                {saving
                  ? t('bots.customGroups.common.saving', 'Saving...')
                  : isEditing
                    ? t('bots.customGroups.common.saveChanges', 'Save changes')
                    : t('bots.customGroups.project.createAction', 'Create project')}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
