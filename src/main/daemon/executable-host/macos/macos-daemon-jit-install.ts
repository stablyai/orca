import { mkdir, mkdtemp, open } from 'node:fs/promises'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { errorMessage } from '#shared/errors/error-message'
import { normalizeTagToVersion } from '#shared/updater/release-channel'
import { rm } from '../../../filesystem/asar-transparent-fs'
import { inspectAndExtractTar } from '../../../orcad/updates/orcad-release-tar'
import { BunAotDownloadError } from '../../../bun-runtime/bun-aot-runtime-stream'
import {
  keptDownloadIn,
  removeStaleKeptDownloads
} from '../../../bun-runtime/daemon-jit-unfinished-check'
import {
  selfCheckDaemonJitRuntime,
  throwIfUnwanted,
  withDownloadedDaemonJit,
  type DaemonJitInstallOptions
} from '../../../bun-runtime/daemon-jit-download'
import { ensurePrivateDirAsync } from '../../endpoint/publication/daemon-private-file-modes'
import {
  describeMacDaemonCopy,
  MAC_DAEMON_COPY_PREFIX,
  MacDaemonSignatureError,
  macDaemonCopyBundlePath,
  publishMacDaemonCopy,
  readMacBundleCdHash,
  resolveRunningMacAppBundle,
  verifyMacDaemonCopy
} from './macos-daemon-bundle'
import { MacCheckTimeoutError } from './daemon-mac-code-identity'
import { retireUnusedMacDaemonCopy } from './macos-daemon-bundle-retirement'
import {
  listReadyMacDaemonJitCopies,
  macDaemonJitCopiesToKeep,
  recordMacDaemonJitReady
} from './macos-daemon-jit-copy'

const PREPARE_TIMEOUT_MS = 180_000
/** Nobody waits for it, and one check of Node's smaller copy took up to 43 s on Intel. */
const CHECK_TIMEOUT_MS = 120_000

/** Outside the copies' own names, so their collection never sees it. */
export const keptMacDaemonJitFolder = (root: string): string => join(root, 'unfinished-checks')

async function readSignedInfo(bundle: string, signal: AbortSignal): Promise<unknown> {
  const result = await runProcess({
    program: '/usr/bin/plutil',
    args: ['-convert', 'json', '-o', '-', join(bundle, 'Contents', 'Info.plist')],
    timeoutMs: CHECK_TIMEOUT_MS,
    maxOutputBytes: 64 * 1024,
    signal
  })
  signal.throwIfAborted()
  if (result.timedOut) {
    throw new MacCheckTimeoutError('plutil timed out')
  }
  if (result.code === null) {
    throw new Error('plutil was stopped')
  }
  return result.code === 0 ? JSON.parse(result.stdout) : null
}

/** Orca signs both helpers of every version alike, so only the sealed Info.plist tells them apart. */
async function assertIsJitHelperFor(
  bundle: string,
  version: string,
  signal: AbortSignal
): Promise<void> {
  const info = await readSignedInfo(bundle, signal)
  const isExpected =
    typeof info === 'object' &&
    info !== null &&
    'OrcaAgentsRuntime' in info &&
    info.OrcaAgentsRuntime === 'bun-jit' &&
    'CFBundleShortVersionString' in info &&
    info.CFBundleShortVersionString === version
  if (!isExpected) {
    throw new BunAotDownloadError(
      'signature_invalid',
      `The download is not the JIT terminal host of ${version}.`
    )
  }
}

/** Returns the CDHash. Running out of time is no verdict, so it never counts as a bad signature. */
async function unpackAndCheckSignature(
  tarPath: string,
  copy: string,
  version: string,
  downloadSignal: AbortSignal
): Promise<string> {
  const expired = AbortSignal.timeout(PREPARE_TIMEOUT_MS)
  const signal = AbortSignal.any([downloadSignal, expired])
  const bundle = macDaemonCopyBundlePath(copy)
  const parent = join(bundle, '..')
  try {
    await mkdir(parent, { recursive: true, mode: 0o700 })
    await inspectAndExtractTar(tarPath, parent, signal).catch((error: unknown) => {
      throw signal.aborted ? error : new BunAotDownloadError('unpack_failed', String(error))
    })
    await rm(tarPath, { force: true })
    const appBundle = await resolveRunningMacAppBundle({ timeoutMs: CHECK_TIMEOUT_MS, signal })
    await verifyMacDaemonCopy(bundle, appBundle, signal, {
      notarized: true,
      timeoutMs: CHECK_TIMEOUT_MS
    })
    await assertIsJitHelperFor(bundle, version, signal)
    return await readMacBundleCdHash(bundle, signal, CHECK_TIMEOUT_MS)
  } catch (error) {
    if (error instanceof MacDaemonSignatureError) {
      throw new BunAotDownloadError('signature_invalid', error.message)
    }
    const isOutOfTime =
      error instanceof MacCheckTimeoutError || (expired.aborted && !downloadSignal.aborted)
    if (isOutOfTime && !(error instanceof BunAotDownloadError)) {
      throw new BunAotDownloadError('signature_timeout', errorMessage(error))
    }
    throw error
  }
}

/** Nothing from the download runs until its signature, notarization, version and kind have passed. */
export async function installMacDaemonJitCopy(
  root: string,
  options: DaemonJitInstallOptions
): Promise<{ downloadedBytes: number }> {
  const version = normalizeTagToVersion(options.appVersion)
  await ensurePrivateDirAsync(root)
  // The PID keeps our collector from deleting it.
  const staging = await mkdtemp(
    join(root, `${MAC_DAEMON_COPY_PREFIX}download.staging-${process.pid}-`)
  )
  try {
    return await withDownloadedDaemonJit(
      { ...options, kept: keptDownloadIn(keptMacDaemonJitFolder(root), version) },
      join(staging, 'asset'),
      async (tarPath, downloadSignal) => {
        const copy = join(staging, 'copy')
        const cdHash = await unpackAndCheckSignature(tarPath, copy, version, downloadSignal)
        const { execPath } = describeMacDaemonCopy(copy, 'bun-jit')
        await selfCheckDaemonJitRuntime(execPath, version, downloadSignal)
        throwIfUnwanted(options, downloadSignal)
        // A power cut after the rename must not leave an empty file that counts as checked.
        const file = await open(execPath, 'r')
        await file.sync().finally(() => file.close())
        await recordMacDaemonJitReady(copy, version)
        const target = describeMacDaemonCopy(
          join(root, `${MAC_DAEMON_COPY_PREFIX}${cdHash}`),
          'bun-jit'
        )
        await publishMacDaemonCopy(root, copy, target, downloadSignal)
      }
    )
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => {})
  }
}

/** Never deletes a copy that a live process runs from. */
export async function removeUnusedMacDaemonJitCopies(
  root: string,
  appVersion: string,
  selection: 'on' | 'failed' | 'off'
): Promise<void> {
  const keep = await macDaemonJitCopiesToKeep(root, appVersion)
  const current = normalizeTagToVersion(appVersion)
  const mayStart = (version: string): boolean =>
    selection === 'on' || (selection === 'failed' && version !== current)
  for (const { directory, version } of await listReadyMacDaemonJitCopies(root)) {
    if (!mayStart(version) || !keep.has(directory)) {
      await retireUnusedMacDaemonCopy(directory)
    }
  }
  await removeStaleKeptDownloads(keptMacDaemonJitFolder(root), current, mayStart)
}
