import { copyFile, mkdir, rename, rm } from 'node:fs/promises'
import { win32 } from 'node:path'
import { app } from 'electron'
import { runProcess } from '@orca/process-host'
import { spawnDetachedWithoutInheritance } from '@orca/process-host/isolated-detached-spawn'
import { getTarProgram } from '#shared/archives/zip-extractor-command'
import { getMainHttpClient } from '../../network/http-client'
import { downloadVerifiedArchive } from '../../node-runtime/runtime-archive-download'
import { getReleaseDownloadUrl } from '../releases/updater-release-readiness'
import { PORTABLE_ZIP, portableRoot } from '../../portable/portable-package'

const MAX_ARCHIVE_BYTES = 1024 * 1024 * 1024

let stagedVersion: string | undefined

function portablePath(...parts: string[]): string {
  if (!portableRoot) {
    throw new Error('Missing portable application root')
  }
  return win32.join(portableRoot, ...parts)
}

const launcherPath = (): string => portablePath('Orca.exe')

async function fetchArchiveSha256(url: string, signal: AbortSignal): Promise<string> {
  const response = await getMainHttpClient().fetch(`${url}.sha256`, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)])
  })
  const text = await response.text()
  const digest = /^([a-f0-9]{64}) {2}(\S+)\s*$/.exec(text)
  if (!response.ok || !digest || digest[2] !== PORTABLE_ZIP) {
    throw new Error('The portable release has no valid checksum.')
  }
  return digest[1]
}

// The launcher outside `app` is not part of the swap, so bring it to this app's version first.
async function refreshLauncher(): Promise<void> {
  const copy = portablePath('.portable', 'launcher.exe')
  await copyFile(win32.join(process.resourcesPath, 'bin', 'orca-portable.exe'), copy)
  await rename(copy, launcherPath())
}

/** Downloads and unpacks beside the running app; the launcher verifies signatures and swaps. */
export async function stagePortableUpdate(
  version: string,
  signal: AbortSignal,
  onProgress: (percent: number, bytes: number) => void,
  onDownloadComplete?: () => void
): Promise<void> {
  stagedVersion = undefined
  const archive = portablePath('.portable', 'download.zip')
  const staging = portablePath('.portable', 'staging')
  const url = `${getReleaseDownloadUrl(`v${version}`)}/${PORTABLE_ZIP}`
  await rm(archive, { force: true })
  await rm(staging, { recursive: true, force: true })
  try {
    await mkdir(staging, { recursive: true })
    const archiveSha256 = await fetchArchiveSha256(url, signal)
    let total: number | null = null
    await downloadVerifiedArchive(
      { label: 'Orca portable update', url, archiveSha256, maxArchiveBytes: MAX_ARCHIVE_BYTES },
      archive,
      getMainHttpClient().fetch,
      signal,
      undefined,
      (bytes) => {
        const percent = total ? Math.floor((bytes / total) * 100) : 0
        onProgress(percent, bytes)
      },
      undefined,
      (bytes) => {
        total = bytes
      }
    )
    signal.throwIfAborted()
    // Download finished; disarm download stall tracking before bounded local extraction and staging.
    onDownloadComplete?.()
    // Relative paths keep a non-ASCII portable folder out of tar's arguments.
    const unpacked = await runProcess({
      program: getTarProgram(),
      args: ['-xf', '..\\download.zip', '--strip-components', '2', 'Orca/app'],
      cwd: staging,
      timeoutMs: 10 * 60_000,
      signal
    })
    signal.throwIfAborted()
    if (unpacked.code !== 0) {
      throw new Error(`Could not unpack the portable update: ${unpacked.stderr.trim()}`)
    }
    await refreshLauncher()
    const verified = await runProcess({
      program: launcherPath(),
      args: ['--stage', version],
      cwd: portableRoot,
      timeoutMs: 5 * 60_000,
      signal
    })
    signal.throwIfAborted()
    if (verified.code !== 0) {
      throw new Error(verified.stderr.trim() || 'Could not verify the portable update.')
    }
    stagedVersion = version
  } finally {
    await rm(archive, { force: true }).catch(() => undefined)
    await rm(staging, { recursive: true, force: true }).catch(() => undefined)
  }
}

export async function installPortableUpdate(version: string, relaunch: boolean): Promise<void> {
  if (stagedVersion !== version) {
    throw new Error('Please download this portable update again.')
  }
  const args = ['--apply', String(process.pid), version, relaunch ? 'restart' : 'stop']
  if (app.commandLine.hasSwitch('user-data-dir')) {
    args.push(`--user-data-dir=${app.getPath('userData')}`)
  }
  const child = spawnDetachedWithoutInheritance({
    program: launcherPath(),
    args,
    cwd: portableRoot
  })
  if (!child.pid) {
    await new Promise<void>((resolve, reject) => {
      child.once('error', reject)
      child.once('spawn', resolve)
    })
  }
  child.unref()
  stagedVersion = undefined
  setImmediate(() => app.quit())
}
