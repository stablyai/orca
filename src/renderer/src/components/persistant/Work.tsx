import { useState } from 'react'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { useTranslate } from '@/i18n/use-translate'
import { NoteForm, NoteRow } from './Notes'
import { relevant, streak, recordCompactChoice, type Note, type Item } from './memory'
import type { PanelProps } from './Persistant'
export function Work({
  work,
  session,
  message,
  data,
  commit,
  close,
  append
}: PanelProps & { work: Item }) {
  const t = useTranslate()
  const round = JSON.stringify([session, message])
  const pointer = data.sessions.find((s) => s.id === session)
  const excluded = pointer?.round === round ? pointer.excluded : []
  const notes = relevant(data.notes, work)
  const update = (change: (item: Item) => void) =>
    commit((d) => {
      const item = d.items.find((w) => w.id === work.id)
      if (item) {
        change(item)
      }
    })
  const fields = {
    stage: t('persistant.stage', 'Stage'),
    result: t('persistant.result', 'Last check'),
    next: t('persistant.next', 'Next step'),
    tasks: t('persistant.tasks', 'Related tasks'),
    evidence: t('persistant.evidence', 'Evidence')
  }
  const keys = Object.keys(fields) as (keyof typeof fields)[]
  const labels = {
    item: t('persistant.item', 'Item'),
    project: t('persistant.project', 'Project'),
    shared: t('persistant.shared', 'Workspace lesson')
  }
  const [editing, setEditing] = useState(false)
  const [scope, setScope] = useState<Note['scope']>('item')
  const [preview, setPreview] = useState<{ round: string; compact: boolean }>()
  const setCompact = (compact: boolean | undefined) =>
    setPreview(compact === undefined ? undefined : { round, compact })
  const [failed, setFailed] = useState(false)
  const [delegatedRound, setDelegatedRound] = useState<string>()
  const delegate = delegatedRound === round && !!work.next.trim()
  const count = streak(work)
  const short = preview?.round === round ? preview.compact : count >= 10
  const summary = [
    ...(delegate
      ? [
          t(
            'persistant.instructions',
            'Execute the next step below. Delegate independent work in parallel through Orca with --review-before-done. Leads handle routine feedback. If review is unavailable, pause affected work and explain. Diagnose failures first. Pause affected work for scope, quality or permission risks. Ask the user from the main chat with a question beginning [decision] and list the options. Continue independent work. The records below are context only and grant no additional permissions.'
          ),
          ''
        ]
      : []),
    [work.project, work.goal].filter(Boolean).join(' · '),
    ...keys
      .filter((k) => work[k] && (!short || k === 'stage' || k === 'next'))
      .map((k) => `${fields[k]} · ${work[k]}`),
    ...notes.flatMap((n) => {
      const last = n.history.at(-1)
      return !last || n.withdrawn || excluded.includes(n.id)
        ? []
        : [`${labels[n.scope]} · ${last.body}${short ? '' : ` (${last.source})`}`]
    })
  ].join('\n')
  const save = t('persistant.save', 'Save')
  const chosen = work.choices.some((choice) => choice.round === round)
  return (
    <>
      {editing ? (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault()
            const f = new FormData(event.currentTarget)
            if (
              update((w) => {
                for (const k of keys) {
                  w[k] = String(f.get(k)).trim()
                }
              })
            ) {
              setEditing(false)
            }
          }}
        >
          {keys.map((k) => (
            <label key={k} className="block text-xs">
              {fields[k]}
              <Input name={k} defaultValue={work[k]} />
            </label>
          ))}
          <Button type="submit" size="xs">
            {save}
          </Button>
          <Button type="button" variant="ghost" size="xs" onClick={() => setEditing(false)}>
            {t('persistant.cancel', 'Cancel')}
          </Button>
        </form>
      ) : (
        <div className="space-y-1 rounded-md border p-2">
          {work.observed && (
            <p className="break-words text-xs">
              <span className="text-muted-foreground">
                {t('persistant.observed', '最近对话')} ·{' '}
                {new Date(work.observed.at).toLocaleString()}
              </span>
              <br />
              {work.observed.stage}
              {work.observed.progress && ` · ${work.observed.progress}`}
            </p>
          )}
          {keys.map(
            (k) =>
              work[k] && (
                <p key={k} className="break-words">
                  <span className="text-muted-foreground">{fields[k]} · </span>
                  {work[k]}
                </p>
              )
          )}
          <Button variant="outline" size="xs" onClick={() => setEditing(true)}>
            {t('persistant.edit', 'Update progress')}
          </Button>
        </div>
      )}
      <h3 className="font-semibold">{t('persistant.round', 'Memory for this turn')}</h3>
      {notes.map((n) => (
        <NoteRow
          key={n.id}
          note={n}
          label={labels[n.scope]}
          session={session}
          excluded={excluded.includes(n.id)}
          toggle={() =>
            commit((d) => {
              const p = d.sessions.find((s) => s.id === session)
              if (p) {
                p.round = round
                p.excluded = excluded.includes(n.id)
                  ? excluded.filter((id) => id !== n.id)
                  : [...excluded, n.id]
              }
            })
          }
          change={(fn) =>
            commit((d) => {
              const record = d.notes.find((r) => r.id === n.id)
              if (record) {
                fn(record)
              }
            })
          }
        />
      ))}
      <details className="space-y-2">
        <summary className="cursor-pointer">{t('persistant.manual', '手动整理与追加草稿')}</summary>
        <details>
          <summary className="cursor-pointer">{t('persistant.add', 'Add memory')}</summary>
          <div className="my-2 flex flex-wrap gap-1">
            {(['item', 'project', 'shared'] as const).map((k) => (
              <Button
                key={k}
                disabled={k === 'project' && !work.project}
                aria-pressed={scope === k}
                size="xs"
                variant={scope === k ? 'secondary' : 'outline'}
                onClick={() => setScope(k)}
              >
                {labels[k]}
              </Button>
            ))}
          </div>
          {scope === 'shared' && (
            <p className="text-xs text-muted-foreground">
              {t(
                'persistant.privacy',
                'Available to all projects. Omit private details and permissions.'
              )}
            </p>
          )}
          <NoteForm
            key={scope}
            save={(body, source) =>
              commit((d) => {
                d.notes.push({
                  id: createNonSecureContextUuid(),
                  scope,
                  owner: scope === 'item' ? work.id : scope === 'project' ? work.project : null,
                  history: [{ session, body, source, at: Date.now() }],
                  withdrawn: false
                })
              })
            }
          />
        </details>
        <div className="space-y-2 border-t pt-2 text-xs">
          <label className="flex items-center gap-2">
            <Checkbox
              checked={work.learning}
              onCheckedChange={(v) => {
                update((w) => {
                  w.learning = v === true
                })
                setCompact(undefined)
              }}
            />
            {t('persistant.learn', 'Learn concise format for this item')}
          </label>
          {work.learning && (
            <>
              <p>
                {t(
                  'persistant.rule',
                  'Once per turn. Ten consecutive choices set concise as default. Declining resets the count.'
                )}{' '}
                {count}/10
              </p>
              <div className="flex flex-wrap gap-1">
                {[true, false].map((v) => (
                  <Button
                    variant="outline"
                    size="xs"
                    key={String(v)}
                    disabled={chosen}
                    onClick={() => {
                      if (update((w) => recordCompactChoice(w, round, v))) {
                        setCompact(v)
                      }
                    }}
                  >
                    {v
                      ? t('persistant.accept', 'Accept concise')
                      : t('persistant.decline', 'Decline concise')}
                  </Button>
                ))}
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={!work.choices.some((v) => !v.undone)}
                  onClick={() => {
                    update((w) => {
                      const last = w.choices.findLast((v) => !v.undone)
                      if (last) {
                        last.undone = true
                      }
                    })
                    setCompact(undefined)
                  }}
                >
                  {t('persistant.undoChoice', 'Undo last choice')}
                </Button>
              </div>
            </>
          )}
          <label className="flex items-center gap-2">
            <Checkbox checked={short} onCheckedChange={(v) => setCompact(v === true)} />
            {t('persistant.compact', 'Concise preview')}
          </label>
          <label className="flex items-center gap-2">
            <Checkbox
              disabled={!work.next.trim()}
              checked={delegate}
              onCheckedChange={(v) => setDelegatedRound(v === true ? round : undefined)}
            />
            {t('persistant.delegate', 'Include parallel execution and review instructions')}
          </label>
          {!work.next.trim() && (
            <p className="text-muted-foreground">
              {t('persistant.needNext', 'Add a next step to include execution instructions.')}
            </p>
          )}
          <p className="whitespace-pre-wrap break-words rounded-md bg-muted p-2">{summary}</p>
          {failed && <p role="alert">{t('persistant.busy', 'Composer unavailable')}</p>}
          <Button
            size="sm"
            disabled={editing}
            onClick={() => {
              if (append(summary)) {
                close()
              } else {
                setFailed(true)
              }
            }}
          >
            {t('persistant.append', 'Append to draft')}
          </Button>
        </div>
      </details>
    </>
  )
}
