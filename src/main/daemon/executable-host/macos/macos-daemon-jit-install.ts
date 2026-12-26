import { mkdir, mkdtemp, open } from 'node:fs/promises'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { normalizeTagToVersion } from '../../../../shared/updater/release-channel'
import { rm } from '../../../filesystem/asar-transparent-fs'
import { inspectAndExtractTar } from '../../../orcad/updates/orcad-release-tar'
import { BunAotDownloadError } from '../../../bun-runtime/bun-aot-runtime-stream'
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
import { retireUnusedMacDaemonCopy } from './macos-daemon-bundle-retirement'
import {
  listReadyMacDaemonJitCopies,
  macDaemonJitCopiesToKeep,
  recordMacDaemonJitReady
} from './macos-daemon-jit-copy'

const PREPARE_TIMEOUT_MS = 180_000

async function readSignedInfo(bundle: string, signal: AbortSignal): Promise<unknown> {
  const result = await runProcess({
    program: '/usr/bin/plutil',
    args: ['-convert', 'json', '-o', '-', join(bundle, 'Contents', 'Info.plist')],
    timeoutMs: 5_000,
    maxOutputBytes: 64 * 1024,
    signal
  })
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
      options,
      join(staging, 'asset'),
      async (tarPath, downloadSignal) => {
        const signal = AbortSignal.any([downloadSignal, AbortSignal.timeout(PREPARE_TIMEOUT_MS)])
        const copy = join(staging, 'copy')
        const bundle = macDaemonCopyBundlePath(copy)
        const parent = join(bundle, '..')
        await mkdir(parent, { recursive: true, mode: 0o700 })
        await inspectAndExtractTar(tarPath, parent, signal).catch((error: unknown) => {
          throw signal.aborted ? error : new BunAotDownloadError('unpack_failed', String(error))
        })
        await rm(tarPath, { force: true })
        await verifyMacDaemonCopy(bundle, await resolveRunningMacAppBundle(), signal, {
          notarized: true
        }).catch((error: unknown) => {
          throw error instanceof MacDaemonSignatureError
            ? new BunAotDownloadError('signature_invalid', error.message)
            : error
        })
        await assertIsJitHelperFor(bundle, version, signal)
        const cdHash = await readMacBundleCdHash(bundle, signal)
        const { execPath } = describeMacDaemonCopy(copy, 'bun-jit')
        await selfCheckDaemonJitRuntime(execPath, version, signal)
        throwIfUnwanted(options, signal)
        // A power cut after the rename must not leave an empty file that counts as checked.
        const file = await open(execPath, 'r')
        await file.sync().finally(() => file.close())
        await recordMacDaemonJitReady(copy, version)
        const target = describeMacDaemonCopy(
          join(root, `${MAC_DAEMON_COPY_PREFIX}${cdHash}`),
          'bun-jit'
        )
        await publishMacDaemonCopy(root, copy, target, signal)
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
  for (const { directory, version } of await listReadyMacDaemonJitCopies(root)) {
    const mayStart = selection === 'on' || (selection === 'failed' && version !== current)
    if (!mayStart || !keep.has(directory)) {
      await retireUnusedMacDaemonCopy(directory)
    }
  }
}
