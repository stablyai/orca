import { z } from 'zod'

const text = z.string()
const revision = z.object({ body: text, source: text, session: text, at: z.number() })
const note = z.object({
  id: text,
  scope: z.enum(['project', 'item', 'shared']),
  owner: text.nullable(),
  history: z.array(revision),
  withdrawn: z.boolean()
})
const item = z.object({
  id: text,
  project: text.nullable(),
  goal: text,
  stage: text,
  result: text,
  next: text,
  tasks: text,
  evidence: text,
  observed: z
    .object({ at: z.number(), session: text, row: text, stage: text, progress: text })
    .optional(),
  learning: z.boolean(),
  choices: z.array(z.object({ round: text, accepted: z.boolean(), undone: z.boolean() }))
})
const book = z.object({
  paused: z.boolean().optional(),
  items: z.array(item),
  notes: z.array(note),
  sessions: z.array(
    z.object({
      id: text,
      current: text,
      seen: text.optional(),
      seenAt: z.number().optional(),
      round: text,
      excluded: z.array(text)
    })
  )
})
export type Book = z.infer<typeof book>
export type Item = z.infer<typeof item>
export type Note = z.infer<typeof note>

export function storageKey(
  profile: string,
  user: string | null,
  host: string,
  workspace: string,
  origin?: string
): string {
  return `persistant:v1:${JSON.stringify([profile, user, host, workspace, origin])}`
}

export function readBook(raw: string | null): Book {
  return raw === null ? { items: [], notes: [], sessions: [] } : book.parse(JSON.parse(raw))
}

export function saveBook(
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  key: string,
  expected: string | null,
  value: Book
): string {
  const raw = JSON.stringify(book.parse(value))
  if (storage.getItem(key) !== expected) {
    throw new Error('Stale workspace')
  }
  storage.setItem(key, raw)
  return raw
}

export function selectItem(data: Book, session: string, id: string) {
  const pointer = data.sessions.find((s) => s.id === session)
  if (pointer) {
    pointer.current = id
  } else {
    data.sessions.push({ id: session, current: id, round: '', excluded: [] })
  }
}

export function relevant(notes: Note[], work: Item) {
  return notes.filter(
    (n) =>
      n.scope === 'shared' ||
      (n.scope === 'item' ? n.owner === work.id : work.project !== null && n.owner === work.project)
  )
}

export function recordCompactChoice(work: Item, round: string, accepted: boolean) {
  if (!work.learning || work.choices.some((c) => c.round === round)) {
    return
  }
  work.choices.push({ round, accepted, undone: false })
}

export function streak(work: Item) {
  let count = 0
  for (const choice of work.choices) {
    if (!choice.undone) {
      count = choice.accepted ? count + 1 : 0
    }
  }
  return work.learning ? count : 0
}
