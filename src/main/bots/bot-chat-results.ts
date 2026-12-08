import { lstat, readdir } from 'node:fs/promises'
import { join, relative } from 'node:path'
import * as z from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { getDiskBaselineSignature } from '../../shared/file-write/disk-baseline-signature'
import { BOT_CHAT_RECORDS_DIRECTORY, BOT_CHAT_RESULTS } from '../../shared/bots/bot-chat-documents'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'
import { runSerializedLocalFileWrite } from '../filesystem/local-file-io/local-disk-write-precondition'
import { durableWriteTempPath, writeFileDurable } from '../filesystem/durable-file-write'
import { publishBotResults, readResultsFile } from './bot-chat-results-file'
import {
  previousResultSignatures,
  readResultsMarkdown,
  rebaseResultItem,
  type ResultItem
} from './bot-results-list-markdown'

const INDEX_NAME = '.orca-chat-results.json'
const Index = lazyZodSchema(() =>
  z.object({
    version: z.literal(2).optional(),
    revision: z.string().optional(),
    entries: z.array(
      z.object({ key: z.string(), text: z.string(), at: z.number(), origin: z.string().optional() })
    ),
    seen: z.array(
      z.object({
        path: z.string(),
        entries: z.array(z.tuple([z.string(), z.string()])),
        whole: z.literal(true).optional(),
        links: z.array(z.tuple([z.string(), z.string()])).optional()
      })
    )
  })
)

type IndexState = z.infer<typeof Index>
type Seen = IndexState['seen'][number]
type RankedItem = Pick<ResultItem, 'text' | 'kind'> & {
  keys: string[]
  at: number
  origin?: string
}

async function legacyResultPaths(home: string): Promise<string[]> {
  const records = join(home, BOT_CHAT_RECORDS_DIRECTORY)
  const paths: string[] = []
  try {
    if ((await lstat(records)).isDirectory()) {
      for (const directory of await readdir(records, { withFileTypes: true })) {
        if (directory.isDirectory() && /^[a-zA-Z0-9_-]+$/u.test(directory.name)) {
          paths.push(join(records, directory.name, BOT_CHAT_RESULTS))
        }
      }
    }
  } catch (error) {
    if (errnoCodeOrUnknown(error) !== 'ENOENT') {
      throw error
    }
  }
  return paths.sort()
}

function itemKeys(item: ResultItem): string[] {
  return [...new Set(item.links.map((link) => link.key))]
}

function rankRoot(items: ResultItem[], index: IndexState, mtime: number): RankedItem[] {
  const previous = new Map(index.entries.map((entry) => [entry.key, entry]))
  return items.map((item) => {
    const keys = itemKeys(item)
    const last = previous.get(JSON.stringify(keys))
    if (last?.text === item.text) {
      return { keys, kind: item.kind, text: item.text, at: last.at, origin: last.origin }
    }
    const [legacy] = keys.length === 1 ? previousResultSignatures(item) : []
    const old = !index.version && legacy ? previous.get(legacy[0]) : undefined
    return {
      keys,
      kind: item.kind,
      text: item.text,
      at: old && getDiskBaselineSignature(old.text) === legacy?.[1] ? old.at : mtime
    }
  })
}

function renderResults(root: string | undefined, slots: ResultItem[], items: RankedItem[]): string {
  const source = root ?? '# 결과물\n'
  const eol = source.includes('\r\n') ? '\r\n' : '\n'
  const joinItems = (items: RankedItem[]) =>
    items
      .map((item, i) => {
        const before = items[i - 1]
        const separator =
          before && (before.kind === 'paragraph' || item.kind === 'paragraph') ? eol + eol : eol
        return i === 0 ? item.text : separator + item.text
      })
      .join('')
  if (slots.length === 0) {
    if (items.length === 0) {
      return source
    }
    const gap =
      source.length === 0 || /(?:\r?\n){2}$/u.test(source)
        ? ''
        : source.endsWith('\n')
          ? eol
          : eol + eol
    return source + gap + joinItems(items) + eol
  }
  // The original spans between result items belong to the user, including prose and definitions.
  const extra = Math.max(0, items.length - slots.length)
  let rendered = source.slice(0, slots[0].start)
  for (const [i, slot] of slots.entries()) {
    const inserted = i === 0 ? items.slice(0, extra + 1) : items.slice(extra + i, extra + i + 1)
    const first = inserted[0]
    const before = i === 0 ? undefined : items[extra + i - 1]
    const preceding = i === 0 ? '' : source.slice(slots[i - 1].end, slot.start)
    if (
      before &&
      first &&
      preceding === eol &&
      (before.kind === 'paragraph' || first.kind === 'paragraph')
    ) {
      rendered += eol
    }
    rendered += preceding + joinItems(inserted)
  }
  return rendered + source.slice(slots.at(-1)!.end)
}

async function mergeLegacy(
  home: string,
  paths: string[],
  items: RankedItem[],
  seen: Seen[]
): Promise<{ changed: boolean; seen: Seen[] }> {
  const snapshots = new Map(seen.map((snapshot) => [snapshot.path, snapshot]))
  const occupied = new Map<string, RankedItem>()
  for (const item of items) {
    for (const key of item.keys) {
      occupied.set(key, item)
    }
  }
  const sources = await Promise.all(
    paths.map(async (path) => ({ path, file: await readResultsFile(path) }))
  )
  sources.sort((a, b) => (b.file?.mtime ?? 0) - (a.file?.mtime ?? 0))
  let changed = false
  for (const { path, file } of sources) {
    if (!file) {
      continue
    }
    const origin = relative(home, path)
    const prior = snapshots.get(origin)
    const previous = new Map(prior?.entries)
    const previousLinks = new Map(prior?.links)
    const current = new Map<string, string>()
    const currentLinks = new Map<string, string>()
    for (const parsed of readResultsMarkdown(path, file.text)) {
      const keys = itemKeys(parsed)
      const identity = JSON.stringify(keys)
      const signature = getDiskBaselineSignature(parsed.text)
      current.set(identity, signature)
      for (const link of parsed.links) {
        currentLinks.set(link.key, getDiskBaselineSignature(link.legacyText))
      }
      if (
        prior?.whole
          ? previous.get(identity) === signature
          : previousResultSignatures(parsed).every(([key, hash]) => previous.get(key) === hash)
      ) {
        continue
      }
      const existing = occupied.get(keys[0])
      if (
        existing?.origin === origin &&
        JSON.stringify(existing.keys) === identity &&
        keys.every((key) => occupied.get(key) === existing)
      ) {
        const text = rebaseResultItem(parsed, new Set())
        if (text !== existing.text) {
          existing.text = text
          existing.at = file.mtime
          changed = true
        }
        continue
      }
      // Adding a link beside an old one does not re-register a previously removed destination.
      const added = keys.filter((key) => {
        if (occupied.has(key)) {
          return false
        }
        if (prior?.whole) {
          return previous.has(identity) || previousLinks.get(key) !== currentLinks.get(key)
        }
        return !previous.has(key) || keys.length === 1
      })
      if (added.length === 0) {
        continue
      }
      const item = {
        keys: added,
        text: rebaseResultItem(parsed, new Set(keys.filter((key) => !added.includes(key)))),
        kind: parsed.kind,
        at: file.mtime,
        ...(added.length === keys.length ? { origin } : {})
      }
      items.push(item)
      for (const key of added) {
        occupied.set(key, item)
      }
      changed = true
    }
    snapshots.set(origin, {
      path: origin,
      entries: [...current],
      whole: true,
      links: [...currentLinks]
    })
  }
  return { changed, seen: [...snapshots.values()] }
}

/** The Markdown is authoritative; the index records ordering and what has already been imported. */
export async function reconcileBotResults(home: string): Promise<string | null> {
  const path = join(home, BOT_CHAT_RESULTS)
  const indexPath = join(home, INDEX_NAME)
  return runSerializedLocalFileWrite(
    path,
    async () => {
      const [root, persisted, legacyPaths] = await Promise.all([
        readResultsFile(path),
        readResultsFile(indexPath),
        legacyResultPaths(home)
      ])
      const index: IndexState = persisted
        ? Index.parse(JSON.parse(persisted.text))
        : { entries: [], seen: [] }
      const slots = root ? readResultsMarkdown(path, root.text) : []
      const items = rankRoot(slots, index, root?.mtime ?? 0)
      const previous = new Map(index.entries.map((entry) => [entry.key, entry.text]))
      const rootChanged = items.some(
        (item) => previous.get(JSON.stringify(item.keys)) !== item.text
      )
      const legacy = await mergeLegacy(home, legacyPaths, items, index.seen)
      items.sort((left, right) => right.at - left.at)
      const entries = items.map(({ keys, text, at, origin }) => ({
        key: JSON.stringify(keys),
        text,
        at,
        origin
      }))
      const revision =
        rootChanged || legacy.changed
          ? getDiskBaselineSignature(JSON.stringify([index.revision, entries]))
          : index.revision
      if (items.length > 0) {
        const content = renderResults(root?.text, slots, items)
        if (content !== root?.text && !(await publishBotResults(path, content, root))) {
          return null
        }
      }
      if (persisted || entries.length || legacy.seen.length) {
        const state = JSON.stringify({ version: 2, entries, seen: legacy.seen, revision })
        if (state !== persisted?.text) {
          await writeFileDurable(durableWriteTempPath(indexPath), indexPath, state, 0o600)
        }
      }
      return items.length > 0 ? (revision ?? null) : null
    },
    () => null
  )
}
