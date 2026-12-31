import { randomUUID } from 'node:crypto'
import {
  link,
  lstat,
  mkdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
  unlink,
  writeFile
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { linkTargetsMatch } from './codex-home-link-target'
import {
  CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY,
  getSystemCodexHomePath
} from './codex-home-path-resolution'
import {
  getResourceCopyMarkerPath,
  hashCopiedResourceContents,
  parseCopiedResourceMarker,
  type CopiedResourceMarker
} from './codex-managed-home-resource-copy-marker'
import {
  isPathWithinDirectory,
  probeAsync,
  sameNormalizedPath,
  type GlobalOverrideSource
} from './codex-global-instructions-override-source'

export const RESOURCE_COPIES_DIR = '.orca-resource-copies'
const WINDOWS_RENAME_RETRY_DELAYS_MS = [15, 30, 60] as const
const HARDLINK_UNSUPPORTED_CODES = new Set(['EPERM', 'EACCES', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'])

export type MarkerInspection = {
  safe: boolean
  marker: CopiedResourceMarker | null
  rawText: string | null
}

const activeHomeOperations = new Map<string, Promise<unknown>>()

/** Serializes override verification/publication per managed home within this process. */
export async function withManagedHomeOverrideLock<T>(
  managedHomePath: string,
  run: () => Promise<T>
): Promise<T> {
  const key = normalizeRuntimePathForComparison(managedHomePath)
  const previous = activeHomeOperations.get(key) ?? Promise.resolve()
  const current = previous.catch(() => {}).then(run)
  const settled = current.then(
    () => undefined,
    () => undefined
  )
  activeHomeOperations.set(key, settled)
  try {
    return await current
  } finally {
    if (activeHomeOperations.get(key) === settled) {
      activeHomeOperations.delete(key)
    }
  }
}

function isExistErrno(error: unknown): boolean {
  return errnoCodeOrUnknown(error) === 'EEXIST'
}

function isHardLinkUnsupportedError(error: unknown): boolean {
  const code = errnoCodeOrUnknown(error)
  return HARDLINK_UNSUPPORTED_CODES.has(code) || (process.platform === 'win32' && code === 'EISDIR')
}

function isTransientWindowsRenameError(error: unknown): boolean {
  if (process.platform !== 'win32') {
    return false
  }
  const code = errnoCodeOrUnknown(error)
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES'
}

async function renameWithWindowsRetryAsync(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(from, to)
      return
    } catch (error) {
      const delay = WINDOWS_RENAME_RETRY_DELAYS_MS[attempt]
      if (delay === undefined || !isTransientWindowsRenameError(error)) {
        throw error
      }
      await new Promise((resolveDelay) => setTimeout(resolveDelay, delay))
    }
  }
}

export async function inspectSafeOverrideMarker(
  managedHomeRealPath: string
): Promise<MarkerInspection> {
  const dirPath = join(managedHomeRealPath, RESOURCE_COPIES_DIR)
  const dirProbe = await probeAsync(() => lstat(dirPath))
  if (dirProbe.kind === 'absent') {
    return { safe: true, marker: null, rawText: null }
  }
  if (
    dirProbe.kind !== 'present' ||
    dirProbe.value.isSymbolicLink() ||
    !dirProbe.value.isDirectory()
  ) {
    return { safe: false, marker: null, rawText: null }
  }
  const dirReal = await probeAsync(() => realpath(dirPath))
  if (dirReal.kind !== 'present' || !isPathWithinDirectory(dirReal.value, managedHomeRealPath)) {
    return { safe: false, marker: null, rawText: null }
  }
  const markerPath = getResourceCopyMarkerPath(
    managedHomeRealPath,
    CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY
  )
  const markerProbe = await probeAsync(() => lstat(markerPath))
  if (markerProbe.kind === 'absent') {
    return { safe: true, marker: null, rawText: null }
  }
  if (
    markerProbe.kind !== 'present' ||
    markerProbe.value.isSymbolicLink() ||
    !markerProbe.value.isFile()
  ) {
    return { safe: false, marker: null, rawText: null }
  }
  const textProbe = await probeAsync(() => readFile(markerPath, 'utf-8'))
  if (textProbe.kind !== 'present') {
    return { safe: true, marker: null, rawText: null }
  }
  return {
    safe: true,
    marker: parseCopiedResourceMarker(textProbe.value),
    rawText: textProbe.value
  }
}

async function writeMarkerAtomicallyAsync(
  managedHomeRealPath: string,
  marker: CopiedResourceMarker
): Promise<string> {
  const markerPath = getResourceCopyMarkerPath(
    managedHomeRealPath,
    CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY
  )
  const dirPath = dirname(markerPath)
  await mkdir(dirPath, { recursive: true })
  const dirStat = await lstat(dirPath)
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new Error(`Unsafe marker directory at ${dirPath}`)
  }
  const tempPath = join(
    dirPath,
    `.${CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY}.orca-tmp-${randomUUID()}`
  )
  // Unique writeToken lets guarded rollback avoid clobbering another publication's committed marker.
  const payload = `${JSON.stringify({ ...marker, writeToken: randomUUID() }, null, 2)}\n`
  try {
    await writeFile(tempPath, payload, { mode: 0o600, flag: 'wx' })
    await renameWithWindowsRetryAsync(tempPath, markerPath)
    return payload
  } catch (error) {
    await unlink(tempPath).catch(() => {})
    throw error
  }
}

async function restorePreviousMarkerIfStillOwnedAsync(args: {
  managedHomeRealPath: string
  managedOverridePath: string
  writtenPayload: string
  previousRawText: string | null
  expectedSha256?: string
}): Promise<void> {
  const markerPath = getResourceCopyMarkerPath(
    args.managedHomeRealPath,
    CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY
  )
  const currentText = await readFile(markerPath, 'utf-8').catch(() => null)
  if (currentText !== args.writtenPayload) {
    return
  }
  if (args.expectedSha256 !== undefined) {
    const onDisk = await readFile(args.managedOverridePath).catch(() => null)
    if (onDisk !== null && hashCopiedResourceContents(onDisk) === args.expectedSha256) {
      return
    }
  }
  if (args.previousRawText === null) {
    await rm(markerPath, { force: true }).catch(() => {})
    return
  }
  const tempPath = join(
    dirname(markerPath),
    `.${CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY}.orca-restore-${randomUUID()}`
  )
  try {
    await writeFile(tempPath, args.previousRawText, { mode: 0o600, flag: 'wx' })
    await renameWithWindowsRetryAsync(tempPath, markerPath)
  } catch {
    await unlink(tempPath).catch(() => {})
  }
}

async function publishExclusiveCopy(
  tempPath: string,
  managedOverridePath: string,
  bytes: Buffer
): Promise<'published' | 'appeared'> {
  try {
    await link(tempPath, managedOverridePath)
    return 'published'
  } catch (error) {
    if (isExistErrno(error)) {
      return 'appeared'
    }
    if (!isHardLinkUnsupportedError(error)) {
      throw error
    }
  }
  try {
    await writeFile(managedOverridePath, bytes, { flag: 'wx' })
    return 'published'
  } catch (error) {
    if (isExistErrno(error)) {
      return 'appeared'
    }
    throw error
  }
}

async function writeAtomicManagedOverrideCopy(args: {
  managedHomeRealPath: string
  managedOverridePath: string
  source: GlobalOverrideSource
  previousMarkerRawText: string | null
  allowReplaceExisting: boolean
}): Promise<'published' | 'appeared'> {
  const tempPath = join(
    args.managedHomeRealPath,
    `.${CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY}.orca-tmp-${randomUUID()}`
  )
  let writtenMarkerPayload: string | null = null
  try {
    await writeFile(tempPath, args.source.bytes, { flag: 'wx' })
    writtenMarkerPayload = await writeMarkerAtomicallyAsync(args.managedHomeRealPath, {
      sourcePath: args.source.systemOverridePath,
      contentHash: args.source.sha256
    })
    if (args.allowReplaceExisting) {
      await renameWithWindowsRetryAsync(tempPath, args.managedOverridePath)
      return 'published'
    }
    const outcome = await publishExclusiveCopy(
      tempPath,
      args.managedOverridePath,
      args.source.bytes
    )
    await unlink(tempPath).catch(() => {})
    if (outcome === 'appeared') {
      await restorePreviousMarkerIfStillOwnedAsync({
        managedHomeRealPath: args.managedHomeRealPath,
        managedOverridePath: args.managedOverridePath,
        writtenPayload: writtenMarkerPayload,
        previousRawText: args.previousMarkerRawText
      })
    }
    return outcome
  } catch (error) {
    await unlink(tempPath).catch(() => {})
    if (writtenMarkerPayload !== null) {
      await restorePreviousMarkerIfStillOwnedAsync({
        managedHomeRealPath: args.managedHomeRealPath,
        managedOverridePath: args.managedOverridePath,
        writtenPayload: writtenMarkerPayload,
        previousRawText: args.previousMarkerRawText,
        expectedSha256: args.source.sha256
      })
    }
    throw error
  }
}

export async function materializeManagedOverride(args: {
  managedHomeRealPath: string
  managedOverridePath: string
  source: GlobalOverrideSource
  preferCopy: boolean
  previousMarkerRawText: string | null
  allowReplaceExisting: boolean
}): Promise<'published' | 'appeared'> {
  if (!args.preferCopy && !args.allowReplaceExisting) {
    const recordLink = !sameNormalizedPath(args.source.sourceHomePath, getSystemCodexHomePath())
    let writtenMarkerPayload: string | null = null
    try {
      if (recordLink) {
        writtenMarkerPayload = await writeMarkerAtomicallyAsync(args.managedHomeRealPath, {
          sourcePath: args.source.systemOverridePath,
          isLink: true
        })
      }
      await symlink(args.source.systemOverridePath, args.managedOverridePath)
      return 'published'
    } catch (error) {
      if (writtenMarkerPayload !== null) {
        await restorePreviousMarkerIfStillOwnedAsync({
          managedHomeRealPath: args.managedHomeRealPath,
          managedOverridePath: args.managedOverridePath,
          writtenPayload: writtenMarkerPayload,
          previousRawText: args.previousMarkerRawText
        })
      }
      // Never fall back to overwriting an account file that appeared concurrently.
      if (isExistErrno(error)) {
        return 'appeared'
      }
    }
  }
  return writeAtomicManagedOverrideCopy({
    managedHomeRealPath: args.managedHomeRealPath,
    managedOverridePath: args.managedOverridePath,
    source: args.source,
    previousMarkerRawText: args.previousMarkerRawText,
    allowReplaceExisting: args.allowReplaceExisting
  })
}

export function isOrcaOwnedLink(linkTarget: string, marker: CopiedResourceMarker | null): boolean {
  if (marker?.isLink && linkTargetsMatch(linkTarget, marker.sourcePath)) {
    return true
  }
  return linkTargetsMatch(
    linkTarget,
    join(getSystemCodexHomePath(), CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY)
  )
}

async function unlinkAllowAbsent(targetPath: string): Promise<boolean> {
  try {
    await unlink(targetPath)
    return true
  } catch (error) {
    return isDefinitiveAbsence(error)
  }
}

export async function cleanupRemovedManagedOverrideBestEffort(
  managedHomeRealPath: string
): Promise<void> {
  await withManagedHomeOverrideLock(managedHomeRealPath, async () => {
    const managedOverridePath = join(managedHomeRealPath, CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY)
    const markerInfo = await inspectSafeOverrideMarker(managedHomeRealPath)
    if (!markerInfo.safe) {
      return
    }
    const targetProbe = await probeAsync(() => lstat(managedOverridePath))
    if (targetProbe.kind !== 'present') {
      return
    }
    const markerPath = getResourceCopyMarkerPath(
      managedHomeRealPath,
      CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY
    )
    if (targetProbe.value.isSymbolicLink()) {
      const linkTarget = await readlink(managedOverridePath).catch(() => null)
      if (
        linkTarget !== null &&
        isOrcaOwnedLink(linkTarget, markerInfo.marker) &&
        (await unlinkAllowAbsent(managedOverridePath))
      ) {
        await rm(markerPath, { force: true }).catch(() => {})
      }
      return
    }
    if (
      targetProbe.value.isFile() &&
      markerInfo.marker &&
      !markerInfo.marker.isLink &&
      typeof markerInfo.marker.contentHash === 'string'
    ) {
      const bytes = await readFile(managedOverridePath).catch(() => null)
      if (
        bytes &&
        hashCopiedResourceContents(bytes) === markerInfo.marker.contentHash &&
        (await unlinkAllowAbsent(managedOverridePath))
      ) {
        await rm(markerPath, { force: true }).catch(() => {})
      }
    }
  })
}
