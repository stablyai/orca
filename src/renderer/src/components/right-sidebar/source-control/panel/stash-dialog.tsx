import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { StashEntry } from '../../../../../../shared/git/commands/git-stash'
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
import { useTranslate } from '@/i18n/use-translate'

export function StashDialog({
  mode,
  worktreePath,
  onClose,
  onRefresh
}: {
  mode: 'save' | 'apply'
  worktreePath: string
  onClose: () => void
  onRefresh: () => Promise<void>
}) {
  const t = useTranslate()
  const [message, setMessage] = useState('')
  const [includeUntracked, setIncludeUntracked] = useState(false)
  const [entries, setEntries] = useState<StashEntry[] | null>(null)
  const [oid, setOid] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submitting = useRef(false)
  const api = window.api.git.stash
  useEffect(() => {
    if (mode !== 'apply' || !api) {
      return
    }
    let active = true
    void api({ worktreePath, request: { action: 'list' } }).then(
      (result) => {
        if (!active) {
          return
        }
        const list = result.entries ?? []
        setEntries(list)
        setOid(list[0]?.oid ?? '')
      },
      (err) => {
        if (active) {
          setError(String(err))
        }
      }
    )
    return () => {
      active = false
    }
  }, [api, mode, worktreePath])

  async function submit() {
    if (!api || submitting.current || (mode === 'apply' && !oid)) {
      return
    }
    submitting.current = true
    setBusy(true)
    setError('')
    try {
      const result = await api({
        worktreePath,
        request:
          mode === 'save' ? { action: 'save', message, includeUntracked } : { action: 'apply', oid }
      })
      toast.success(
        mode === 'save'
          ? result.output?.trim() || t('stashMenu.saved', 'Changes stashed')
          : t('stashMenu.restored', 'Stash restored')
      )
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      submitting.current = false
      setBusy(false)
      void onRefresh().catch((err) => toast.error(String(err)))
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !submitting.current) {
          onClose()
        }
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {mode === 'save'
              ? t('stashMenu.save', 'Stash changes…')
              : t('stashMenu.apply', 'Restore stash…')}
          </DialogTitle>
          <DialogDescription className="break-all">{worktreePath}</DialogDescription>
        </DialogHeader>
        {mode === 'save' ? (
          <>
            <Input
              aria-label={t('stashMenu.note', 'Optional message')}
              placeholder={t('stashMenu.note', 'Optional message')}
              disabled={busy}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
            />
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                disabled={busy}
                checked={includeUntracked}
                onChange={(e) => setIncludeUntracked(e.target.checked)}
              />
              {t('stashMenu.include', 'Include untracked files')}
            </label>
          </>
        ) : entries?.length ? (
          <select
            className="w-full rounded-md border border-input bg-background p-2 text-sm"
            aria-label={t('stashMenu.select', 'Choose a stash')}
            disabled={busy}
            value={oid}
            onChange={(e) => setOid(e.target.value)}
          >
            {entries.map((entry) => (
              <option key={entry.label} value={entry.oid}>
                {entry.label}
              </option>
            ))}
          </select>
        ) : !error ? (
          <p className="text-sm text-muted-foreground">
            {entries
              ? t('stashMenu.empty', 'No stashes in this repository')
              : t('stashMenu.loading', 'Loading stashes…')}
          </p>
        ) : null}
        {error && (
          <p role="alert" className="whitespace-pre-wrap break-words text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button disabled={busy || (mode === 'apply' && !oid)} onClick={() => void submit()}>
            {mode === 'save'
              ? t('stashMenu.create', 'Stash')
              : t('stashMenu.restore', 'Restore and keep stash')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
