import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { access, link, mkdtemp, open, realpath, rename, rm, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Preview, Selection } from './protocol'

const maxBytes = 128 * 1024

export async function readDocument(target: string) {
  const handle = await open(
    target,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | constants.O_NONBLOCK
  )
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size > maxBytes) {
      throw new Error('Preview supports Markdown files up to 128 KiB.')
    }
    const data = await handle.readFile()
    if (data.length > maxBytes || data.includes(0)) {
      throw new Error('This file is outside the editable text limit.')
    }
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data)
    return { text, digest: createHash('sha256').update(data).digest('hex'), info }
  } finally {
    await handle.close()
  }
}

export async function saveSource({
  entry,
  target,
  text,
  digest
}: Pick<Selection, 'entry' | 'target'> & Preview) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > maxBytes) {
    throw new Error('Edits must fit within 128 KiB.')
  }
  const bytes = Buffer.from(text, 'utf8')
  if (bytes.includes(0) || bytes.toString('utf8') !== text) {
    throw new Error('Use valid Unicode text without null characters.')
  }
  await access(target, constants.W_OK)
  const original = await readDocument(target)
  if (original.digest !== digest) {
    throw new Error('The source changed on disk. Copy your draft and reload before saving.')
  }
  if (original.info.nlink !== 1) {
    throw new Error('Use the source editor to edit a hard-linked file.')
  }
  const staging = await mkdtemp(join(dirname(target), '.orca-context-'))
  const draft = join(staging, 'draft')
  const held = join(staging, 'original')
  let keepOriginal = false
  try {
    const handle = await open(draft, 'wx', 0o600)
    try {
      await handle.writeFile(bytes)
      await handle.chmod(original.info.mode & 0o777)
      await handle.sync()
    } finally {
      await handle.close()
    }
    // Prove this volume supports no-overwrite publication before moving the source.
    try {
      await link(draft, held)
    } catch (error) {
      throw new Error(
        'Inline saving needs hard link support. Open the source folder in Orca to edit this file.',
        { cause: error }
      )
    }
    await unlink(held)
    if ((await realpath(entry)) !== target) {
      throw new Error('The source moved. Refresh the panel before continuing.')
    }
    // Check the file actually moved. Publishing and restoring must both yield to a new writer.
    await rename(target, held)
    try {
      const current = await readDocument(held)
      if (
        current.digest !== digest ||
        current.info.nlink !== 1 ||
        current.info.ino !== original.info.ino ||
        current.info.dev !== original.info.dev
      ) {
        throw new Error('Source changed during save. Reload before saving.')
      }
      await link(draft, target)
    } catch (error) {
      try {
        await link(held, target)
      } catch {
        keepOriginal = true
        throw new Error(
          `Could not restore the source without overwriting another file. Original kept at ${held}.`,
          { cause: error }
        )
      }
      throw error
    }
    return { text, digest: createHash('sha256').update(bytes).digest('hex') }
  } finally {
    await rm(keepOriginal ? draft : staging, { recursive: !keepOriginal, force: true })
  }
}
