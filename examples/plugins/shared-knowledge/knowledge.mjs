import { createHash } from 'node:crypto'
import { lstat, mkdir, open, readdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { readNote, saveNote, validId } from './notes.mjs'
import { classify } from './distill.mjs'

const pageSize = 12
const postPattern = /^p-\d{13}-[a-f0-9-]{36}$/
const sessionPattern = /^(orca_session_id|codex|claude):[a-zA-Z0-9][a-zA-Z0-9_-]{0,100}$/
const defaultPrompt =
  '开始任务前，先查看公共看板。只在需要时读取引用的笔记。需要交接时，发布简短摘要并标明来源，不要分享密钥或私密对话。'

export function sessionRef(value) {
  if (!value) {
    return undefined
  }
  if (typeof value !== 'string' || !sessionPattern.test(value)) {
    throw new Error('Use orca_session_id:<id>, codex:<id> or claude:<id>.')
  }
  return value
}

async function folder(root) {
  const dir = join(root, '.knowledge')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  if (!(await lstat(dir)).isDirectory()) {
    throw new Error('Invalid knowledge folder.')
  }
  return dir
}

async function optional(dir, id, extension) {
  try {
    return await readNote(dir, id, extension)
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error
    }
    return null
  }
}

export async function prompt(root) {
  const note = await optional(await folder(root), 'prompt', 'md')
  const text = note?.markdown ?? defaultPrompt
  if (text.length > 2000) {
    throw new Error('Prompt exceeds 2000 characters.')
  }
  return { text, revision: note?.revision ?? null }
}

export async function setPrompt(root, { text, revision }) {
  if (typeof text !== 'string' || !text.trim() || text.length > 2000) {
    throw new Error('Enter 1–2000 characters.')
  }
  return saveNote(await folder(root), {
    id: 'prompt',
    markdown: text,
    expectedRevision: revision ?? undefined
  })
}

async function post(dir, id) {
  if (typeof id !== 'string' || !postPattern.test(id)) {
    throw new Error('Invalid post ID.')
  }
  const { markdown, revision } = await readNote(dir, id, 'json')
  const { summary, session, note, author, updated, kind, sources, automatic } = JSON.parse(markdown)
  if (
    typeof summary !== 'string' ||
    summary.length > 160 ||
    typeof author !== 'string' ||
    author.length > 48 ||
    !Number.isFinite(updated) ||
    (note && (typeof note !== 'string' || !validId(note))) ||
    (!session && !note)
  ) {
    throw new Error('Invalid post data.')
  }
  return {
    summary,
    session: sessionRef(session),
    note,
    author,
    updated,
    id,
    revision,
    kind: ['decision', 'preference', 'result', 'lesson'].includes(kind) ? kind : undefined,
    automatic: automatic === true,
    sources: Array.isArray(sources) ? sources.slice(0, 4).map(sessionRef) : []
  }
}

async function postIds(dir) {
  return (await readdir(dir))
    .filter((name) => name.endsWith('.json'))
    .map((name) => name.slice(0, -5))
    .filter((id) => postPattern.test(id))
    .sort()
    .toReversed()
}

// Older installations have no index. The original post files remain the archive.
async function index(dir) {
  const file = await optional(dir, 'active', 'json')
  if (!file) {
    const ids = await postIds(dir)
    return { active: ids.slice(0, pageSize), total: ids.length }
  }
  const { active, total } = JSON.parse(file.markdown)
  if (
    !Number.isSafeInteger(total) ||
    !Array.isArray(active) ||
    total < active.length ||
    active.length > pageSize ||
    !active.every((id) => postPattern.test(id))
  ) {
    throw new Error('Invalid board index.')
  }
  return { active, total, revision: file.revision }
}

function normalized(summary) {
  return summary
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .replace(/[。.!！]+$/u, '')
    .trim()
}

function selectActive(posts) {
  // Reserve eight places for recent items. The rest favor decisions and corroborated lessons.
  const priority = (p) =>
    (['decision', 'preference'].includes(p.kind) ? 3 : p.kind === 'lesson' ? 2 : 0) +
    Math.min(2, p.sources.length)
  const keep = new Set(
    posts.slice(0, 8).concat(
      posts
        .slice(8)
        .sort((a, b) => priority(b) - priority(a))
        .slice(0, 4)
    )
  )
  return posts.filter((p) => keep.has(p)).map((p) => p.id)
}

async function commitPost(
  root,
  dir,
  { id, summary, note, session, expectedRevision },
  author,
  automatic
) {
  const state = await index(dir)
  const active = await Promise.all(state.active.map((key) => post(dir, key)))
  const text = summary.trim().replace(/\s+/g, ' ')
  const digest = createHash('sha256').update(normalized(text)).digest('hex').slice(0, 36)
  const same = (p) =>
    normalized(p.summary) === normalized(text) && (!note || !p.note || note === p.note)
  let duplicate = !id && active.find(same)
  const all = await postIds(dir)
  if (!id && !duplicate && all.length > active.length) {
    for (const key of all) {
      if (key.endsWith(digest) && !state.active.includes(key)) {
        const old = await post(dir, key)
        if (same(old)) {
          duplicate = old
          break
        }
      }
    }
  }
  const original = id ? await post(dir, id) : duplicate
  if (id && !expectedRevision) {
    throw new Error('Read the latest revision first.')
  }
  const linkedNote = note ?? original?.note
  if (linkedNote) {
    if (typeof linkedNote !== 'string' || !validId(linkedNote)) {
      throw new Error('Invalid note ID.')
    }
    await readNote(root, linkedNote)
  }
  const source = sessionRef(session ?? original?.session)
  if (!source && !linkedNote) {
    throw new Error('Include a session reference or an existing note ID.')
  }
  const oldSources = original ? [original.session, ...original.sources] : []
  const sources = [...new Set(oldSources.filter((value) => value && value !== source))].slice(0, 4)
  const entry = {
    summary: duplicate ? duplicate.summary : text,
    note: linkedNote || undefined,
    session: source,
    sources,
    author,
    updated: Date.now(),
    kind: classify(text),
    automatic: duplicate ? duplicate.automatic : automatic
  }
  let stamp = Date.now()
  while (all.includes(`p-${stamp}-${digest}`)) {
    stamp++
  }
  const key = original?.id ?? `p-${stamp}-${digest}`
  const saved = await saveNote(
    dir,
    {
      id: key,
      markdown: JSON.stringify(entry),
      expectedRevision: duplicate ? duplicate.revision : expectedRevision
    },
    'json'
  )
  const result = { ...entry, ...saved }
  const next = selectActive([result, ...active.filter((p) => p.id !== key)])
  await saveNote(
    dir,
    {
      id: 'active',
      markdown: JSON.stringify({ active: next, total: all.length + (original ? 0 : 1) }),
      expectedRevision: state.revision
    },
    'json'
  )
  return { ...result, merged: Boolean(duplicate) }
}

export async function publish(root, args, author, automatic = false) {
  if (typeof args.summary !== 'string' || !args.summary.trim() || args.summary.length > 160) {
    throw new Error('Enter a summary of 1–160 characters.')
  }
  const dir = await folder(root)
  const lock = join(dir, '.board.lock')
  for (let attempt = 0; ; attempt++) {
    try {
      const file = await open(lock, 'wx', 0o600)
      await file.close()
      break
    } catch (error) {
      if (error.code !== 'EEXIST' || attempt >= 50) {
        throw error
      }
      await delay(10 + Math.random() * 20)
    }
  }
  try {
    return await commitPost(root, dir, args, author, automatic)
  } finally {
    await unlink(lock)
  }
}

export async function board(root, before, id) {
  const dir = await folder(root)
  if (id) {
    return { posts: [await post(dir, id)], nextBefore: null }
  }
  const { active, total } = await index(dir)
  if (!before) {
    const posts = await Promise.all(active.map((key) => post(dir, key)))
    const archived = Math.max(0, total - posts.length)
    return { posts, archived, nextBefore: archived ? 'archive' : null }
  }
  if (before !== 'archive' && !postPattern.test(before)) {
    throw new Error('Invalid page cursor.')
  }
  const ids = (await postIds(dir)).filter(
    (key) => !active.includes(key) && (before === 'archive' || key < before)
  )
  const posts = await Promise.all(ids.slice(0, pageSize).map((key) => post(dir, key)))
  return {
    posts,
    archived: total - active.length,
    nextBefore: ids.length > pageSize ? posts.at(-1).id : null
  }
}

export async function activity(root) {
  const note = await optional(await folder(root), 'activity', 'json')
  return { events: note ? JSON.parse(note.markdown) : [], revision: note?.revision }
}

export async function record(root, event) {
  const dir = await folder(root)
  for (let attempt = 0; ; attempt++) {
    const { events, revision } = await activity(root)
    try {
      const markdown = JSON.stringify([{ ...event, time: Date.now() }, ...events.slice(0, 11)])
      await saveNote(dir, { id: 'activity', markdown, expectedRevision: revision }, 'json')
      return
    } catch (error) {
      if (attempt >= 8 || (!error.conflict && error.code !== 'EEXIST')) {
        throw error
      }
      await delay(5 + Math.random() * 20)
    }
  }
}

export async function automation(root) {
  const state = await optional(await folder(root), 'automation', 'json')
  return {
    paused: state ? JSON.parse(state.markdown).paused !== false : false,
    revision: state?.revision ?? null
  }
}

export async function pause(root, { paused, revision }) {
  if (typeof paused !== 'boolean') {
    throw new Error('Expected a pause setting.')
  }
  return saveNote(
    await folder(root),
    {
      id: 'automation',
      markdown: JSON.stringify({ paused }),
      expectedRevision: revision ?? undefined
    },
    'json'
  )
}
