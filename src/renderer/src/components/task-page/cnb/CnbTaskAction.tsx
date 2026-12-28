import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { DialogCancel, DialogError } from '@/components/ui/dialog-parts'
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter
} from '@/components/ui/dialog'
import type {
  CnbAction,
  CnbKind,
  CnbTaskResult,
  CnbTaskRow
} from '#shared/work-items/cnb-native-tasks'
import { requestCnb } from '@/lib/work-items/cnb/cnb-task-client'
import { useCnbLabels } from '@/lib/work-items/cnb/cnb-task-labels'
export function actionScope(action: CnbAction, kind: CnbKind) {
  return ['review', 'lineReview', 'comment', 'editComment'].includes(action)
    ? 'repo-notes:rw'
    : kind === 'issues'
      ? 'repo-issue:rw'
      : 'repo-pr:rw'
}
export function CnbTaskAction({
  action,
  repo,
  kind,
  row,
  entry,
  onClose,
  onSaved
}: {
  action: CnbAction
  repo: string
  kind: CnbKind
  row?: CnbTaskRow
  entry?: NonNullable<CnbTaskResult['entries']>[number]
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const label = useCnbLabels()
  const defaults: Record<string, string> =
    action === 'editComment'
      ? { id: entry?.id ?? '', body: entry?.body ?? '' }
      : action === 'lineReview'
        ? { path: entry?.path ?? '', line: '', side: 'right', body: '' }
        : action === 'edit'
          ? { title: row?.title ?? '', body: row?.body ?? '' }
          : action === 'create'
            ? { title: '', body: '', ...(kind === 'pulls' ? { head: '', base: '' } : {}) }
            : action === 'labels' ||
                action === 'assignees' ||
                action === 'reviewers' ||
                action === 'removeReviewers' ||
                action === 'addAssignees' ||
                action === 'removeAssignees'
              ? {
                  names:
                    action === 'labels'
                      ? (row?.labels ?? '')
                      : action === 'assignees'
                        ? (row?.assignees ?? '')
                        : ''
                }
              : action === 'review'
                ? { event: 'approve', body: '' }
                : action === 'merge'
                  ? { merge_style: 'merge' }
                  : action === 'comment'
                    ? { body: '' }
                    : {}
  const [fields, setFields] = useState(defaults),
    [preview, setPreview] = useState<CnbTaskResult>(),
    [pendingId, setPendingId] = useState<string>(),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const lock = useRef(false),
    [requestId, setRequestId] = useState(() => createNonSecureContextUuid())
  async function submit() {
    if (lock.current) {
      return
    }
    lock.current = true
    setBusy(true)
    setError('')
    try {
      const result = await requestCnb({
        mode: pendingId ? 'releasePending' : preview ? 'confirm' : 'preview',
        repo,
        kind,
        ...(row ? { number: row.number } : {}),
        action,
        fields,
        ...(preview ? { requestId, stamp: preview.stamp } : {}),
        pendingId
      })
      if (pendingId) {
        setPendingId(undefined)
        setPreview(undefined)
        setRequestId(createNonSecureContextUuid())
      } else if (result.pendingId) {
        setPendingId(result.pendingId)
      } else if (preview) {
        onSaved(result.message ?? 'CNB OK')
      } else {
        setPreview(result)
      }
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err))
    }
    lock.current = false
    setBusy(false)
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) {
          onClose()
        }
      }}
    >
      <DialogContent size="form" busy={busy} scrollable>
        <DialogHeader>
          <DialogTitle>{label(action)}</DialogTitle>
          <DialogDescription>
            {repo} · {label(kind === 'pulls' ? 'pr' : 'issue')}
            {row ? ` #${row.number}` : ''}
            {row && ` · ${row.title}`}
          </DialogDescription>
        </DialogHeader>
        {preview ? (
          <section className="grid gap-2">
            <h3 className="text-sm font-medium">{label('reviewRequest')}</h3>
            <pre className="max-h-64 overflow-y-auto scrollbar-sleek whitespace-pre-wrap break-all rounded-md bg-muted/50 p-3 font-mono text-xs">
              {preview.preview}
            </pre>
            <p className="text-xs text-muted-foreground">
              {label('scopes')} · {actionScope(action, kind)}
            </p>
          </section>
        ) : (
          Object.keys(defaults).map((key) => (
            <label key={key} className="grid gap-1 text-sm">
              {label(key)}
              {key === 'body' ? (
                <Textarea
                  disabled={busy}
                  value={fields[key]}
                  onChange={(e) => setFields({ ...fields, [key]: e.target.value })}
                />
              ) : key === 'side' || key === 'event' || key === 'merge_style' ? (
                <Select
                  disabled={busy}
                  value={fields[key]}
                  onValueChange={(v) => setFields({ ...fields, [key]: v })}
                >
                  <SelectTrigger aria-label={label(key)}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(key === 'side'
                      ? ['left', 'right']
                      : key === 'event'
                        ? ['approve', 'request_changes', 'comment']
                        : ['merge', 'squash', 'rebase', 'fast_forward']
                    ).map((v) => (
                      <SelectItem key={v} value={v}>
                        {label(v)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <Input
                  disabled={busy}
                  readOnly={key === 'path' || key === 'id'}
                  value={fields[key]}
                  onChange={(e) => setFields({ ...fields, [key]: e.target.value })}
                />
              )}
            </label>
          ))
        )}
        {pendingId && <DialogError>{label('pendingWrite')}</DialogError>}
        {error && <DialogError>{error}</DialogError>}
        <DialogFooter>
          <DialogCancel variant="ghost" />
          {preview && !pendingId && (
            <Button variant="outline" disabled={busy} onClick={() => setPreview(undefined)}>
              {label('back')}
            </Button>
          )}
          <Button disabled={busy} onClick={() => void submit()}>
            {label(pendingId ? 'releasePending' : preview ? 'confirm' : 'preview')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
