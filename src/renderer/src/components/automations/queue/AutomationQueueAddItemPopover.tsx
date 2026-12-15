import React, { useState } from 'react'
import { Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import type { AutomationQueueItemInput } from '../../../../../shared/automations/queue/automation-queue-types'

const EMPTY = { label: '', title: '', worktreeId: '' }

export function AutomationQueueAddItemPopover({
  onAdd
}: {
  onAdd: (item: AutomationQueueItemInput) => Promise<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(EMPTY)
  const [saving, setSaving] = useState(false)
  const label = draft.label.trim()

  const submit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    if (!label || saving) {
      return
    }
    setSaving(true)
    const title = draft.title.trim()
    const worktreeId = draft.worktreeId.trim()
    const added = await onAdd({
      label,
      ...(title ? { title } : {}),
      ...(worktreeId ? { worktreeId } : {})
    })
    setSaving(false)
    if (added) {
      setDraft(EMPTY)
      setOpen(false)
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="xs">
          <Plus />
          {t('automations.queue.addTicket', 'Add ticket')}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80">
        <form className="flex flex-col gap-3" onSubmit={(event) => void submit(event)}>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="automation-queue-label">
              {t('automations.queue.itemLabel', 'Ticket')}
            </Label>
            <Input
              id="automation-queue-label"
              autoFocus
              required
              maxLength={120}
              placeholder={t('automations.queue.itemLabelPlaceholder', 'OP-46')}
              value={draft.label}
              onChange={(event) => setDraft({ ...draft, label: event.target.value })}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="automation-queue-title">
              {t('automations.queue.itemTitle', 'Title')}
            </Label>
            <Input
              id="automation-queue-title"
              maxLength={2000}
              value={draft.title}
              onChange={(event) => setDraft({ ...draft, title: event.target.value })}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="automation-queue-workspace">
              {t('automations.queue.itemWorkspace', 'Workspace to resume (optional)')}
            </Label>
            <Input
              id="automation-queue-workspace"
              variant="code"
              maxLength={2000}
              placeholder={t('automations.queue.itemWorkspacePlaceholder', 'Workspace id')}
              value={draft.worktreeId}
              onChange={(event) => setDraft({ ...draft, worktreeId: event.target.value })}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>
              {t('automations.queue.cancel', 'Cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={!label || saving}>
              {t('automations.queue.addToQueue', 'Add to queue')}
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  )
}
