import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { access, link, mkdtemp, open, realpath, rename, rm, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { accessWarning, hasBasicPermissions, inlineRestriction } from './source-access'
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
    const buffer = Buffer.alloc(maxBytes + 1)
    let size = 0
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size)
      if (!bytesRead) {
        break
      }
      size += bytesRead
    }
    const data = buffer.subarray(0, size)
    if (data.length > maxBytes || data.includes(0)) {
      throw new Error('This file is outside the editable text limit.')
    }
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data)
    return { text, digest: createHash('sha256').update(data).digest('hex'), info }
  } finally {
    await handle.close()
  }
}

export async function saveSource(
  { entry, target, text, digest }: Pick<Selection, 'entry' | 'target'> & Preview,
  checkOwnership?: () => Promise<void>
) {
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
  const restriction = await inlineRestriction(target, original.info)
  if (restriction) {
    throw new Error(restriction)
  }
  const staging = await mkdtemp(join(dirname(target), '.orca-context-'))
  const draft = join(staging, 'draft')
  const probe = join(staging, 'probe')
  const held = join(staging, 'original')
  let keepOriginal = false
  try {
    if (!(await hasBasicPermissions(staging))) {
      throw new Error(accessWarning)
    }
    const handle = await open(draft, 'wx', 0o600)
    try {
      const created = await handle.stat()
      if (
        created.uid !== original.info.uid ||
        created.gid !== original.info.gid ||
        !(await hasBasicPermissions(draft))
      ) {
        throw new Error(accessWarning)
      }
      await handle.writeFile(bytes)
      await handle.chmod(original.info.mode & 0o777)
      if ((await handle.stat()).mode !== original.info.mode) {
        throw new Error(accessWarning)
      }
      await handle.sync()
    } finally {
      await handle.close()
    }
    // Prove this volume supports no-overwrite publication before moving the source.
    try {
      await link(draft, probe)
    } catch (error) {
      throw new Error(
        'Inline saving needs hard link support. Open the source folder in Orca to edit this file.',
        { cause: error }
      )
    }
    await unlink(probe)
    await checkOwnership?.()
    if ((await realpath(entry)) !== target) {
      throw new Error('The source moved. Refresh the panel before continuing.')
    }
    // Check the file actually moved. Publishing and restoring must both yield to a new writer.
    await rename(target, held)
    try {
      if (!(await hasBasicPermissions(held))) {
        throw new Error(accessWarning)
      }
      const current = await readDocument(held)
      if (
        current.digest !== digest ||
        current.info.nlink !== 1 ||
        current.info.mode !== original.info.mode ||
        current.info.uid !== original.info.uid ||
        current.info.gid !== original.info.gid ||
        current.info.ino !== original.info.ino ||
        current.info.dev !== original.info.dev
      ) {
        throw new Error('Source changed during save. Reload before saving.')
      }
      await checkOwnership?.()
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
    // A writer with an open descriptor can still update the displaced inode.
    keepOriginal = true
    return { text, digest: createHash('sha256').update(bytes).digest('hex'), recoveryPath: held }
  } finally {
    // Cleanup must not replace a committed digest or hide the recovery path on failure.
    const cleanup = keepOriginal
      ? unlink(draft).catch(() => rm(draft, { force: true }))
      : rm(staging, { recursive: true, force: true })
    await cleanup.catch(() => undefined)
  }
}
