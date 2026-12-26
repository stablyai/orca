import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'

export const maxBytes = 32 * 1024

export function validId(id) {
  return /^[a-z0-9][a-z0-9_-]{0,63}$/.test(id) && !/^(con|prn|aux|nul|com\d|lpt\d)$/.test(id)
}

function notePath(root, id, extension) {
  if (!validId(id) || !['md', 'json'].includes(extension)) {
    throw new Error('Invalid note ID.')
  }
  return join(root, `${id}.${extension}`)
}

function revision(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function missingAs(fallback) {
  return (error) => {
    if (error.code === 'ENOENT') {
      return fallback
    }
    throw error
  }
}

export async function readNote(root, id, extension = 'md') {
  const path = notePath(root, id, extension)
  const entry = await lstat(path)
  if (!entry.isFile() || entry.nlink !== 1) {
    throw new Error('Symbolic and hard links are not supported.')
  }
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxBytes) {
      throw new Error('Expected a regular note up to 32 KiB.')
    }
    const bytes = await file.readFile()
    const markdown = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    return { id, revision: revision(bytes), markdown }
  } finally {
    await file.close()
  }
}

export async function saveNote(root, { id, markdown, expectedRevision }, extension = 'md') {
  const path = notePath(root, id, extension)
  if (!markdown.trim() || Buffer.byteLength(markdown) > maxBytes) {
    throw new Error('Provide nonempty Markdown up to 32 KiB.')
  }
  await mkdir(root, { recursive: true, mode: 0o700 })
  // The exclusive staging file serializes writers across independent agent processes.
  const staging = join(root, `.${id}.lock`)
  const file = await open(staging, 'wx', 0o600)
  try {
    try {
      const current = await readNote(root, id, extension).catch(missingAs(undefined))
      if (current?.revision !== expectedRevision) {
        throw Object.assign(
          new Error('Revision conflict. Read the note and merge changes before retrying.'),
          { conflict: true }
        )
      }
      await file.writeFile(markdown)
    } finally {
      await file.close()
    }
    await rename(staging, path)
  } catch (error) {
    await unlink(staging)
    throw error
  }
  return { id, revision: revision(markdown) }
}

export async function searchNotes(root, { query, after }) {
  const names = await readdir(root).catch(missingAs([]))
  const needle = query.trim().toLowerCase()
  const matches = []
  let skipped = 0
  const ids = names.filter((name) => name.endsWith('.md')).map((name) => name.slice(0, -3))
  for (const id of ids.sort()) {
    if (!validId(id) || (after && id <= after)) {
      continue
    }
    let note
    try {
      note = await readNote(root, id)
    } catch {
      skipped++
      continue
    }
    const index = note.markdown.toLowerCase().indexOf(needle)
    if (index === -1 && !id.includes(needle)) {
      continue
    }
    if (matches.length === 20) {
      return { matches, skipped, nextAfter: matches.at(-1).id }
    }
    const start = Math.max(0, index - 60)
    matches.push({ id, excerpt: note.markdown.slice(start, start + 200) })
  }
  return { matches, skipped }
}
