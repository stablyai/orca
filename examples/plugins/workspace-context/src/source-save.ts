import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { access, mkdtemp, open, realpath, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { accessWarning, hasBasicPermissions, inlineRestriction } from './source-access'
import { exchangeFiles, exchangeWarning, fileVersion } from './source-exchange'
import { inlineEditLimit, inlineSizeWarning, type Preview, type Selection } from './protocol'

export async function readDocument(target: string) {
  const handle = await open(
    target,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | constants.O_NONBLOCK
  )
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size > inlineEditLimit) {
      throw new Error(inlineSizeWarning)
    }
    const buffer = Buffer.alloc(inlineEditLimit + 1)
    let size = 0
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size)
      if (!bytesRead) {
        break
      }
      size += bytesRead
    }
    const data = buffer.subarray(0, size)
    if (data.length > inlineEditLimit || data.includes(0)) {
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
  if (typeof text !== 'string' || Buffer.byteLength(text) > inlineEditLimit) {
    throw new Error(inlineSizeWarning)
  }
  const bytes = Buffer.from(text, 'utf8')
  if (bytes.includes(0) || bytes.toString('utf8') !== text) {
    throw new Error('Use valid Unicode text without null characters.')
  }
  await access(target, constants.W_OK)
  const before = await fileVersion(target)
  const original = await readDocument(target)
  if (original.digest !== digest) {
    throw new Error('The source changed on disk. Copy your draft and reload before saving.')
  }
  const restriction = await inlineRestriction(target, original.info)
  if (restriction) {
    throw new Error(restriction)
  }
  const staging = await mkdtemp(join(dirname(target), '.orca-context-'))
  const alternate = join(staging, 'alternate')
  let retain = false
  try {
    if (!(await hasBasicPermissions(staging))) {
      throw new Error(accessWarning)
    }
    const handle = await open(alternate, 'wx', 0o600)
    try {
      const created = await handle.stat()
      if (
        created.uid !== original.info.uid ||
        created.gid !== original.info.gid ||
        !(await hasBasicPermissions(alternate))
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
    const staged = await fileVersion(alternate)
    await checkOwnership?.()
    if ((await realpath(entry)) !== target) {
      throw new Error('The source moved. Refresh the panel before continuing.')
    }
    // A timeout can arrive after the swap. Only clean up a confirmed refusal.
    retain = true
    const result = await exchangeFiles(
      target,
      alternate,
      before,
      staged,
      entry,
      checkOwnership
    ).catch((cause) => {
      throw new Error(`Check the source and the alternate file before retrying. ${alternate}`, {
        cause
      })
    })
    if (result !== 'swapped') {
      retain = false
      if (typeof result === 'object') {
        throw result.refused
      }
      if (result === 'permissions') {
        throw new Error(accessWarning)
      }
      throw new Error(
        result === 'changed' ? 'Source changed during save. Reload before saving.' : exchangeWarning
      )
    }
    const savedDigest = createHash('sha256').update(bytes).digest('hex')
    try {
      const displaced = await readDocument(alternate)
      if (
        displaced.digest !== digest ||
        displaced.info.nlink !== 1 ||
        displaced.info.mode !== original.info.mode ||
        displaced.info.uid !== original.info.uid ||
        displaced.info.gid !== original.info.gid ||
        displaced.info.ino !== original.info.ino ||
        displaced.info.dev !== original.info.dev ||
        !(await hasBasicPermissions(alternate))
      ) {
        throw new Error('Source changed during save.')
      }
    } catch (cause) {
      // Never trade a later writer's change for the displaced version.
      const restored = await restorePreviousFile(
        target,
        alternate,
        staged,
        savedDigest,
        checkOwnership
      ).catch(() => false)
      const reason = cause instanceof Error ? cause.message : 'Could not verify the save.'
      throw new Error(
        `${reason} ${restored ? 'Restored the previous file.' : 'Could not confirm restoration.'} Check the source and the alternate file. ${alternate}`,
        { cause }
      )
    }
    return { text, digest: savedDigest, recoveryPath: alternate }
  } finally {
    if (!retain) {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}

async function restorePreviousFile(
  target: string,
  alternate: string,
  staged: Awaited<ReturnType<typeof fileVersion>>,
  savedDigest: string,
  checkOwnership?: () => Promise<void>
) {
  const current = await fileVersion(target)
  if (current.identity !== staged.identity || (await readDocument(target)).digest !== savedDigest) {
    return false
  }
  return (
    (await exchangeFiles(
      target,
      alternate,
      current,
      await fileVersion(alternate),
      target,
      checkOwnership
    )) === 'swapped'
  )
}
