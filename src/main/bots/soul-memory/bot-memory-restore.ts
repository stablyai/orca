import { z } from 'zod'
import { botMemoryFenceOpeners } from '#shared/bot-memory-fences'
import {
  applyBotMemoryChange,
  botMemoryFactKeys,
  botMemoryLineKey,
  parseBotMemoryFacts,
  type BotMemoryLine
} from '#shared/bot-memory-lines'
import { redactSecretLike } from '#shared/crash-reporting/crash-report-redaction'

import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
const position = lazyZodSchema(() =>
  z.object({
    path: z.array(z.string()),
    left: z.array(z.string()),
    right: z.array(z.string()),
    unique: z.array(z.string()),
    repeated: z.boolean()
  })
)
const located = lazyZodSchema(() =>
  z.object({
    line: z.string(),
    after: z.string().nullable(),
    position: position.optional()
  })
)
const side = lazyZodSchema(() => z.object({ added: z.array(located), removed: z.array(located) }))
export const memoryEffects = lazyZodSchema(() =>
  z.object({
    session: z.string(),
    file: side,
    record: side,
    forget: z.boolean(),
    confirmation: z.boolean()
  })
)
export type MemoryEffects = z.infer<typeof memoryEffects>
export type Located = z.infer<typeof located>
type Section = { path: string[]; start: number; rows: number[] }

// Positions belong to the original snapshot. Never search through newly inserted lines.
function indexOfText(text: string) {
  const lines = text.split(/\r?\n/)
  const fences = botMemoryFenceOpeners(lines)
  const sections: Section[] = []
  const byPath = new Map<string, Section[]>()
  const occurrences = new Map<string, number[]>()
  // A repeated line can still identify a section if every copy belongs to it.
  const owners = new Map<string, Section | null>()
  const factsByKey = new Map<string, number[]>()
  const sectionAt = new Map<number, Section>()
  const headings: string[] = []
  function open(start: number) {
    const path = headings.filter(Boolean)
    const key = JSON.stringify(path)
    const section: Section = { path, start, rows: [] }
    sections.push(section)
    const group = byPath.get(key) ?? []
    group.push(section)
    byPath.set(key, group)
    return section
  }
  let section = open(0)
  lines.forEach((raw, i) => {
    if (fences[i + 1] !== -1 || !raw.trim()) {
      return
    }
    const title = /^\s*(#{1,6})(?:\s|$)/.exec(raw)
    if (title) {
      headings.length = title[1].length - 1
      headings.push(raw)
      section = open(i + 1)
    }
    section.rows.push(i)
    sectionAt.set(i, section)
    const key = botMemoryLineKey({ line: raw, after: null })
    if (key !== null) {
      const matches = factsByKey.get(key) ?? []
      matches.push(i)
      factsByKey.set(key, matches)
    }
    if (!owners.has(raw)) {
      owners.set(raw, section)
    } else if (owners.get(raw) !== section) {
      owners.set(raw, null)
    }
    const hits = occurrences.get(raw) ?? []
    hits.push(i)
    occurrences.set(raw, hits)
  })
  return { lines, sections, byPath, occurrences, owners, sectionAt, factsByKey }
}

export function locateLines(text: string, entries: BotMemoryLine[]): Located[] {
  if (!entries.length) {
    return []
  }
  const { lines, sections, byPath, owners } = indexOfText(text)
  const facts = new Set(parseBotMemoryFacts(text).map((f) => f.line))
  const positions = new Map<string, number[]>()
  const wanted = new Set(entries.map((e) => e.line))
  const found = new Map<number, z.infer<typeof position>>()
  const safe = (raw: string) => raw.length <= 512 && redactSecretLike(raw) === raw
  for (const section of sections) {
    const { path, rows } = section
    const repeated = (byPath.get(JSON.stringify(path))?.length ?? 0) > 1
    const stable = rows.filter((i) => !(wanted.has(lines[i]) && facts.has(i)) && safe(lines[i]))
    const singles = stable.filter((i) => owners.get(lines[i]) === section)
    let cursor = 0
    for (const i of rows) {
      if (!wanted.has(lines[i]) || !facts.has(i)) {
        continue
      }
      const indices = positions.get(lines[i]) ?? []
      indices.push(i)
      positions.set(lines[i], indices)
      while (cursor < stable.length && stable[cursor] < i) {
        cursor++
      }
      found.set(i, {
        path: path.map((raw) => (safe(raw) ? raw : '')),
        repeated,
        left: stable
          .slice(Math.max(0, cursor - 4), cursor)
          .toReversed()
          .map((j) => lines[j]),
        right: stable.slice(cursor, cursor + 4).map((j) => lines[j]),
        unique: [...new Set([...singles.slice(0, 2), ...singles.slice(-2)])].map((j) => lines[j])
      })
    }
  }
  const used = new Map<string, number>()
  return entries.map((entry) => {
    const n = used.get(entry.line) ?? 0
    used.set(entry.line, n + 1)
    const i = positions.get(entry.line)?.[n]
    return i === undefined ? entry : { ...entry, position: found.get(i) }
  })
}

export class UncertainMemoryPosition extends Error {
  constructor() {
    super('Cannot identify the original memory section. Restore its context and retry.')
  }
}

function originalSection(index: ReturnType<typeof indexOfText>, p: z.infer<typeof position>) {
  const { byPath, owners } = index
  const group = byPath.get(JSON.stringify(p.path)) ?? []
  const witnesses = p.unique.flatMap((raw) => {
    const owner = owners.get(raw)
    return owner ? [owner] : []
  })
  const candidates = group.filter((section) => witnesses.every((owner) => owner === section))
  if (candidates.length !== 1 || (p.repeated && !witnesses.length)) {
    throw new UncertainMemoryPosition()
  }
  return candidates[0]
}

function gap(index: ReturnType<typeof indexOfText>, p: z.infer<typeof position>) {
  const section = originalSection(index, p)
  const nearest = (context: string[]) => {
    for (const raw of context) {
      const key = botMemoryLineKey({ line: raw, after: null })
      const hits =
        (key === null ? index.occurrences.get(raw) : index.factsByKey.get(key))?.filter(
          (i) => index.sectionAt.get(i) === section
        ) ?? []
      if (hits.length === 1) {
        return hits[0]
      }
    }
    return undefined
  }
  const left = nearest(p.left)
  const right = nearest(p.right)
  if (left !== undefined && right !== undefined && left >= right) {
    throw new UncertainMemoryPosition()
  }
  return left !== undefined ? left + 1 : (right ?? section.start)
}

export function restoreLines(text: string, entries: Located[]): string {
  if (!entries.length) {
    return text
  }
  const present = botMemoryFactKeys(text)
  const missing = entries.filter((line) => !present.has(botMemoryLineKey(line) ?? ''))
  if (!missing.length) {
    return text
  }
  const index = indexOfText(text)
  const insertions = new Map<number, string[]>()
  let last = 0
  let previous: string | undefined
  for (const entry of missing) {
    let at = 0
    if (entry.position) {
      at = gap(index, entry.position)
    } else if (entry.after !== null) {
      if (previous === entry.after) {
        at = last
      } else {
        const key = botMemoryLineKey({ line: entry.after, after: null })
        const hits =
          index.occurrences.get(entry.after) ??
          (key === null ? [] : (index.factsByKey.get(key) ?? []))
        if (hits.length !== 1) {
          throw new UncertainMemoryPosition()
        }
        at = hits[0] + 1
      }
    }
    previous = entry.line
    if (at < last) {
      throw new UncertainMemoryPosition()
    }
    last = at
    const group = insertions.get(at) ?? []
    group.push(entry.line)
    insertions.set(at, group)
  }
  const result = index.lines.flatMap((line, i) => [...(insertions.get(i) ?? []), line])
  result.push(...(insertions.get(index.lines.length) ?? []))
  return result.join(text.includes('\r\n') ? '\r\n' : '\n')
}

export function reverseSide(
  text: string,
  change: z.infer<typeof side>,
  later: Set<string | null>,
  legacy = false
) {
  const keys = botMemoryFactKeys(text)
  const live = change.added.filter(
    (e) => !later.has(botMemoryLineKey(e)) && keys.has(botMemoryLineKey(e) ?? '')
  )
  const restore =
    live.length === change.added.length
      ? change.removed.filter((e) => !later.has(botMemoryLineKey(e)))
      : []
  if (legacy) {
    return restoreLines(applyBotMemoryChange(text, { added: [], removed: live }), restore)
  }
  if (!live.length) {
    return restoreLines(text, restore)
  }
  const index = indexOfText(text)
  const facts = new Set(parseBotMemoryFacts(text).map((f) => f.line))
  const drop = new Set<number>()
  for (const entry of live) {
    const section = entry.position ? originalSection(index, entry.position) : undefined
    const matches = (index.occurrences.get(entry.line) ?? []).filter(
      (i) => facts.has(i) && !drop.has(i) && (!section || index.sectionAt.get(i) === section)
    )
    if (!matches.length) {
      return text
    }
    let at = matches[0]
    if (matches.length > 1) {
      if (!entry.position) {
        throw new UncertainMemoryPosition()
      }
      let expected = gap(index, entry.position)
      while (drop.has(expected)) {
        expected++
      }
      at = matches.find((i) => i >= expected) ?? -1
      if (at !== expected) {
        throw new UncertainMemoryPosition()
      }
    }
    drop.add(at)
  }
  const kept = index.lines
    .filter((_, i) => !drop.has(i))
    .join(text.includes('\r\n') ? '\r\n' : '\n')
  return restoreLines(kept, restore)
}
