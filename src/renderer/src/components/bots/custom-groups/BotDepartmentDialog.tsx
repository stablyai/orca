import React, { useState } from 'react'
import { Check, Trash2 } from 'lucide-react'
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
  type CustomBotDepartment,
  type CustomBotGroupsConfig
} from '../../../../../shared/bots/custom-bot-groups'
import { hasBotToken, makeCustomGroupId, toggleBotToken } from './custom-group-dialog-utils'

export function BotDepartmentDialog({
  open,
  department,
  config,
  bots,
  onClose,
  onSave
}: {
  open: boolean
  department?: CustomBotDepartment
  config: CustomBotGroupsConfig
  bots: readonly Bot[]
  onClose: () => void
  onSave: (next: CustomBotGroupsConfig, action: 'saved' | 'deleted') => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const isEditing = department !== undefined
  const [name, setName] = useState(department?.name ?? '')
  const [selectedBotIds, setSelectedBotIds] = useState<string[]>(() =>
    department ? [...department.botIds] : []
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
      const targetId = department?.id ?? makeCustomGroupId('dept')
      const selectedSet = new Set(selectedBotIds)
      const selectedBotNames = new Set(
        bots.filter((bot) => hasBotToken(selectedBotIds, bot)).map((bot) => bot.name)
      )

      // Single-department membership: remove newly assigned bots from other departments.
      const cleanedOthers = base.departments
        .filter((item) => item.id !== targetId)
        .map((item) => ({
          ...item,
          botIds: item.botIds.filter(
            (token) => !selectedSet.has(token) && !selectedBotNames.has(token)
          )
        }))

      const nextDept: CustomBotDepartment = {
        id: targetId,
        name: trimmedName.slice(0, 60),
        botIds: selectedBotIds,
        collapsed: department?.collapsed ?? false
      }

      const nextDepartments = isEditing
        ? base.departments.map((item) =>
            item.id === targetId
              ? nextDept
              : (cleanedOthers.find((candidate) => candidate.id === item.id) ?? item)
          )
        : [...cleanedOthers, nextDept]

      await onSave({ ...base, departments: nextDepartments }, 'saved')
      toast.success(
        isEditing
          ? t('bots.customGroups.department.updatedToast', 'Department updated')
          : t('bots.customGroups.department.createdToast', 'Department created')
      )
      onClose()
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : t('bots.customGroups.department.saveFailed', 'Failed to save department')
      )
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async (): Promise<void> => {
    if (!department || saving) {
      return
    }
    if (!confirmDelete) {
      setConfirmDelete(true)
      return
    }
    setSaving(true)
    try {
      const base = sanitizeCustomBotGroupsConfig(config)
      const nextDepartments = base.departments.filter((item) => item.id !== department.id)
      await onSave({ ...base, departments: nextDepartments }, 'deleted')
      toast.success(t('bots.customGroups.department.deletedToast', 'Department deleted'))
      onClose()
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : t('bots.customGroups.department.deleteFailed', 'Failed to delete department')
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
              ? t('bots.customGroups.department.editTitle', 'Edit department')
              : t('bots.customGroups.department.createTitle', 'New department')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'bots.customGroups.department.description',
              'Name the department and pick its bots. Each bot belongs to one department.'
            )}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="custom-dept-name" className="text-xs">
              {t('bots.customGroups.department.nameLabel', 'Department name')}
            </Label>
            <Input
              id="custom-dept-name"
              autoFocus
              value={name}
              onChange={(event) => setName(event.target.value.slice(0, 60))}
              placeholder={t(
                'bots.customGroups.department.namePlaceholder',
                'e.g. Engineering, Operations...'
              )}
              className="h-8 text-xs"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium">
                {t('bots.customGroups.department.membersLabel', 'Select members')}
              </span>
              <span className="text-[11px] text-muted-foreground">
                {t('bots.customGroups.common.selectedCount', '{{count}} selected', {
                  count: selectedBotIds.length
                })}
              </span>
            </div>
            <div className="scrollbar-sleek flex max-h-60 flex-col gap-1 overflow-y-auto rounded-md border border-border p-1.5">
              {bots.length === 0 ? (
                <div className="py-6 text-center text-xs text-muted-foreground">
                  {t('bots.customGroups.common.noBots', 'No bots available')}
                </div>
              ) : (
                bots.map((bot) => {
                  const checked = hasBotToken(selectedBotIds, bot)
                  const otherDept = config.departments.find(
                    (item) => item.id !== department?.id && hasBotToken(item.botIds, bot)
                  )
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
                      {otherDept ? (
                        <span className="shrink-0 text-[10px] text-muted-foreground">
                          {t(
                            'bots.customGroups.department.currentDepartment',
                            'Current: {{name}}',
                            { name: otherDept.name }
                          )}
                        </span>
                      ) : null}
                    </button>
                  )
                })
              )}
            </div>
          </div>

          <DialogFooter className="flex items-center justify-between gap-2 pt-1 sm:justify-between">
            <div>
              {isEditing ? (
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
                    : t('bots.customGroups.department.deleteAction', 'Delete department')}
                </Button>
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
                    : t('bots.customGroups.department.createAction', 'Create department')}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
