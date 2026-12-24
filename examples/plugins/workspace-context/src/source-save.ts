import { createHash } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { access, mkdtemp, open, realpath, rm, type FileHandle } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { accessWarning, hasBasicPermissions, inlineRestriction } from './source-access'
import { exchangeFiles, exchangeWarning, fileIdentity, fileVersion } from './source-exchange'
import { inlineEditLimit, inlineSizeWarning, type Preview, type Selection } from './protocol'

function previewDigest(data: Buffer, identity: string) {
  return createHash('sha256').update(identity).update('\0').update(data).digest('hex')
}

export async function readDocument(target: string) {
  const handle = await open(
    target,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | constants.O_NONBLOCK
  )
  try {
    const info = await handle.stat({ bigint: true })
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
    return { text, digest: previewDigest(data, fileIdentity(info)), info }
  } finally {
    await handle.close()
  }
}

function sameOwner(file: BigIntStats, original: BigIntStats) {
  return file.uid === original.uid && file.gid === original.gid && file.nlink === 1n
}

// Keep the new contents private until we have verified the file displaced by the exchange.
async function verifyPrivateCopy(target: string, digest: string, original: BigIntStats) {
  const live = await readDocument(target)
  return (
    live.digest === digest &&
    sameOwner(live.info, original) &&
    live.info.mode === (original.mode & ~0o077n) &&
    (await hasBasicPermissions(target))
  )
}

export async function saveSource(
  { entry, target, text, digest }: Pick<Selection, 'entry' | 'target'> & Preview,
  checkOwnership?: () => Promise<void>,
  signal?: AbortSignal
) {
  signal?.throwIfAborted()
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
  let handle: FileHandle | undefined
  let retain = false
  try {
    if (!(await hasBasicPermissions(staging))) {
      throw new Error(accessWarning)
    }
    handle = await open(alternate, 'wx', 0o600)
    const created = await handle.stat({ bigint: true })
    if (!sameOwner(created, original.info) || !(await hasBasicPermissions(alternate))) {
      throw new Error(accessWarning)
    }
    await handle.writeFile(bytes)
    await handle.chmod(Number(original.info.mode & 0o700n))
    await handle.sync()
    const staged = await fileVersion(alternate)
    await checkOwnership?.()
    if ((await realpath(entry)) !== target) {
      throw new Error('The source moved. Refresh the panel before continuing.')
    }
    signal?.throwIfAborted()
    // A timeout can arrive after the swap. Only clean up a confirmed refusal.
    retain = true
    const result = await exchangeFiles(
      target,
      alternate,
      before,
      staged,
      entry,
      checkOwnership,
      signal
    ).catch((cause) => {
      throw new Error(`Check the source and the alternate file before retrying. ${alternate}`, {
        cause
      })
    })
    if (result !== 'swapped' && result !== 'unverified') {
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
    const savedDigest = previewDigest(bytes, staged.identity)
    try {
      if (result === 'unverified') {
        throw new Error(accessWarning)
      }
      const displaced = await readDocument(alternate)
      if (
        displaced.digest !== digest ||
        !sameOwner(displaced.info, original.info) ||
        displaced.info.mode !== original.info.mode ||
        !(await hasBasicPermissions(alternate)) ||
        !(await verifyPrivateCopy(target, savedDigest, original.info))
      ) {
        throw new Error('Source changed during save.')
      }
      if (original.info.mode & 0o077n) {
        await handle.chmod(Number(original.info.mode & 0o777n))
        if ((await handle.stat({ bigint: true })).mode !== original.info.mode) {
          throw new Error(accessWarning)
        }
        await handle.sync()
      }
    } catch (cause) {
      // Never trade a later writer's change for the displaced version.
      const restored = await restorePreviousFile(
        target,
        alternate,
        original.info,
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
    await handle?.close()
    if (!retain) {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}

async function restorePreviousFile(
  target: string,
  alternate: string,
  original: BigIntStats,
  savedDigest: string,
  checkOwnership?: () => Promise<void>
) {
  const current = await fileVersion(target)
  if (!(await verifyPrivateCopy(target, savedDigest, original))) {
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
