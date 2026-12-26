import { useMemo, useState } from 'react'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { ExternalLink } from 'lucide-react'
import type { LarkError, LarkTask, LarkTaskList } from '#shared/work-items/lark-tasks'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter
} from '@/components/ui/dialog'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle
} from '@/components/ui/sheet'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { LarkDue } from './LarkTaskRows'
import { LarkFeedback, larkErrorText } from './LarkFeedback'
import { requestLark, useLarkRead } from './use-lark-tasks'

type DialogProps = {
  account: string
  list: LarkTaskList
  onClose: () => void
  onSaved: () => void
}

export function LarkTaskSheet({
  task,
  account,
  list,
  onClose,
  onSaved
}: DialogProps & { task: LarkTask }) {
  const t = useTranslate()
  const { result, reload } = useLarkRead(
    useMemo(() => ({ op: 'detail' as const, task: task.guid }), [task.guid])
  )
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<LarkError>()
  const detail = result?.ok ? result.data : null
  async function toggle() {
    if (!detail || saving) {
      return
    }
    setSaving(true)
    const reply = await requestLark({
      op: 'complete',
      account,
      task: detail.guid,
      completed: !detail.completed
    })
    setSaving(false)
    if (reply.ok) {
      onSaved()
    } else {
      setError(reply.errorCode)
    }
  }
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open && !saving) {
          onClose()
        }
      }}
    >
      <SheetContent>
        <SheetHeader>
          <SheetDescription className="mr-8">
            <span className="block truncate">
              {list.name} {detail?.number}
            </span>
          </SheetDescription>
          <SheetTitle className="wrap-anywhere">{detail?.title ?? task.title}</SheetTitle>
        </SheetHeader>
        {detail ? (
          <div className="flex min-h-0 flex-1 flex-col gap-4 px-4 pb-4">
            <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
              {detail.completed
                ? t('auto.components.TaskPage.issueStateCompleted', 'Completed')
                : t('larkTasks.open', 'Open')}
              <LarkDue due={detail.due} />
              {detail.assignees.join(', ')}
            </div>
            <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap text-sm wrap-anywhere">
              {detail.description}
            </div>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {larkErrorText(error, t)}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-end gap-2">
              {detail.url && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={(event) => {
                    if (detail.url) {
                      openAppHttpLink(detail.url, { event, localSource: true })
                    }
                  }}
                >
                  <ExternalLink />
                  {t('larkTasks.external', 'Open in Lark')}
                </Button>
              )}
              <Button size="sm" disabled={saving} onClick={() => void toggle()}>
                {detail.completed
                  ? t('larkTasks.reopen', 'Reopen')
                  : t('larkTasks.complete', 'Mark complete')}
              </Button>
            </div>
          </div>
        ) : (
          <LarkFeedback
            error={result && !result.ok ? result.errorCode : undefined}
            retry={reload}
          />
        )}
      </SheetContent>
    </Sheet>
  )
}

export function LarkCreateDialog({ account, list, onClose, onSaved }: DialogProps) {
  const t = useTranslate()
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [due, setDue] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<LarkError>()
  const [clientToken] = useState(createNonSecureContextUuid)
  async function create() {
    if (!title.trim() || saving) {
      return
    }
    setSaving(true)
    const reply = await requestLark({
      op: 'create',
      account,
      list: list.guid,
      title,
      description,
      due: due || undefined,
      clientToken
    })
    setSaving(false)
    if (reply.ok) {
      onSaved()
    } else {
      setError(reply.errorCode)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) {
          onClose()
        }
      }}
    >
      <DialogContent size="form" busy={saving}>
        <DialogHeader>
          <DialogTitle>{t('larkTasks.create', 'New task')}</DialogTitle>
          <DialogDescription>{list.name}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault()
            void create()
          }}
        >
          <label className="grid gap-1.5 text-sm">
            {t('auto.components.TaskPage.16cba35bee', 'Title')}
            <Input
              required
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              maxLength={3000}
              disabled={saving}
            />
          </label>
          <label className="grid gap-1.5 text-sm">
            {t('larkTasks.description', 'Description')}
            <Textarea
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              maxLength={30000}
              disabled={saving}
            />
          </label>
          <label className="grid gap-1.5 text-sm">
            {t('larkTasks.due', 'Due date')}
            <Input
              type="date"
              value={due}
              onChange={(event) => setDue(event.target.value)}
              disabled={saving}
            />
          </label>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {larkErrorText(error, t)}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={saving} onClick={onClose}>
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button type="submit" disabled={saving || !title.trim()}>
              {t('larkTasks.submit', 'Create task')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
