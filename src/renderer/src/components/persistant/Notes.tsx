import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { Note } from './memory'

export function NoteForm({
  initial,
  save
}: {
  initial?: Note['history'][number]
  save: (body: string, source: string) => boolean
}) {
  const t = useTranslate()
  return (
    <form
      className="space-y-1 py-2"
      onSubmit={(event) => {
        event.preventDefault()
        const f = new FormData(event.currentTarget)
        const body = String(f.get('body')).trim()
        const source = String(f.get('source')).trim()
        if (body && source && save(body, source)) {
          event.currentTarget.reset()
        }
      }}
    >
      <label className="block text-xs">
        {t('persistant.body', 'Content')}
        <Input name="body" defaultValue={initial?.body} required pattern=".*\S.*" />
      </label>
      <label className="block text-xs">
        {t('persistant.source', 'Source')}
        <Input name="source" defaultValue={initial?.source} required pattern=".*\S.*" />
      </label>
      <Button type="submit" size="xs">
        {t('persistant.save', 'Save')}
      </Button>
    </form>
  )
}

export function NoteRow({
  note,
  label,
  session,
  excluded,
  toggle,
  change
}: {
  note: Note
  label: string
  session: string
  excluded: boolean
  toggle: () => void
  change: (fn: (n: Note) => void) => boolean
}) {
  const t = useTranslate()
  const [editing, setEditing] = useState(false)
  const last = note.history.at(-1)
  if (!last) {
    return null
  }
  return (
    <div className="space-y-1 break-words rounded-md border p-2">
      <p className="text-xs text-muted-foreground">
        {label} · v{note.history.length}
      </p>
      <p className={note.withdrawn || excluded ? 'text-muted-foreground line-through' : ''}>
        {last.body}
      </p>
      <details className="text-xs">
        <summary className="cursor-pointer">
          {t('persistant.history', 'Sources and revisions')}
        </summary>
        {note.history.map((r, i) => (
          <p key={i} className="mt-1">
            v{i + 1} · {r.source} · {r.session} · {new Date(r.at).toLocaleString()}
            <br />
            {r.body}
          </p>
        ))}
      </details>
      <div className="flex flex-wrap gap-1">
        {!note.withdrawn && (
          <>
            <Button variant="outline" size="xs" onClick={toggle}>
              {excluded
                ? t('persistant.include', 'Include this turn')
                : t('persistant.exclude', 'Exclude this turn')}
            </Button>
            <Button variant="ghost" size="xs" onClick={() => setEditing(!editing)}>
              {t('persistant.correct', 'Correct')}
            </Button>
            {note.history.length > 1 && (
              <Button
                size="xs"
                variant="ghost"
                onClick={() => {
                  change((n) => {
                    n.history.pop()
                  })
                  setEditing(false)
                }}
              >
                {t('persistant.undoEdit', 'Undo correction')}
              </Button>
            )}
          </>
        )}
        <Button
          size="xs"
          variant="ghost"
          onClick={() => {
            change((n) => {
              n.withdrawn = !n.withdrawn
            })
            setEditing(false)
          }}
        >
          {note.withdrawn
            ? t('persistant.restore', 'Restore memory')
            : t('persistant.withdraw', 'Withdraw memory')}
        </Button>
      </div>
      {editing && (
        <NoteForm
          initial={last}
          save={(body, source) => {
            const ok = change((n) => {
              n.history.push({ body, source, session, at: Date.now() })
            })
            if (ok) {
              setEditing(false)
            }
            return ok
          }}
        />
      )}
    </div>
  )
}
