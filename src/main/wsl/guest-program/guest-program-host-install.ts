/** Puts the guest helpers on a host while today's relay serves it; the next relay start uses them. */
import { randomBytes } from 'node:crypto'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { GuestHelperSkipReason } from '../../../shared/telemetry/schemas/telemetry-guest-helper-schema'
import { dfAvailableKb } from '../../managed-server/host-state/remote-filesystem-space'
import { halfSpeed, HALF_SPEED_CHUNK_BYTES } from '../../managed-server/install/half-speed-read'
import { isGlibcBelow } from '../../managed-server/install/pinned-runtime-host-target'
import { probeLinuxLibc, UnidentifiedHostLibcError } from '../../node-runtime/linux-libc-probe'
import { BunAotDownloadError } from '../../bun-runtime/bun-aot-runtime-stream'
import { guestHelpersFileSelection } from '../../bun-runtime/linux-server-selection'
import {
  downloadGuestHelpers,
  findGuestHelpers,
  removeGuestHelpers,
  type GuestHelpersFile
} from './guest-program-delivery'
import type { GuestHelpersHost } from './guest-program-host'
import {
  GUEST_HELPERS_INSTALL_FAILURES,
  guestHelpersInstallScript,
  guestHelpersProbeScript
} from './guest-program-host-scripts'
import { trackGuestHelperOnce } from './guest-program-telemetry'

const PROBE_TIMEOUT_MS = 30_000
const INSTALL_TIMEOUT_MS = 60 * 60_000
/** Bun's own floor; an older glibc cannot start the program. */
const GLIBC_FLOOR = { major: 2, minor: 17 }
/** Stays free in the home directory for its user. */
const HOST_RESERVE_KB = 1024 * 1024

const running = new Set<string>()
/** One install try per host and app start; what failed once would likely fail again. */
const settled = new Set<string>()
/** Hosts seen with the program during this app start. */
const installed = new Set<string>()

export function hasGuestHelpers(host: GuestHelpersHost): boolean {
  return installed.has(host.key)
}

export function prepareGuestHelpersInBackground(host: GuestHelpersHost): void {
  if (running.has(host.key) || settled.has(host.key)) {
    return
  }
  running.add(host.key)
  void prepare(host)
    .then((reason) => {
      if (reason) {
        console.warn(`[guest-helpers] ${host.kind} keeps its current helpers: ${reason}`)
        trackGuestHelperOnce(host.key, { phase: 'skipped', host: host.kind, reason })
      }
    })
    .catch((error: unknown) => console.warn('[guest-helpers] Not prepared:', error))
    .finally(() => running.delete(host.key))
}

async function prepare(host: GuestHelpersHost): Promise<GuestHelperSkipReason | null> {
  const found = await findOrDownload()
  if (typeof found === 'string' || !found) {
    return found
  }
  if (guestHelpersFileSelection() !== 'on' || !(await host.mayRun())) {
    return null
  }
  const probe = await runOnHost(host, guestHelpersProbeScript(host.homeDir, found))
  if (probe.code !== 0) {
    return null
  }
  const [kernel, cpu, presence, df] = probe.stdout.trim().split('\n')
  if (presence === 'present') {
    settled.add(host.key)
    installed.add(host.key)
    return null
  }
  const refusal =
    kernel !== 'Linux' || cpu !== 'x86_64' ? 'unsupported_host' : await refuseLibc(host)
  if (refusal) {
    settled.add(host.key)
    return refusal
  }
  const freeKb = dfAvailableKb(df)
  if (freeKb === null || freeKb < found.unpackedBytes / 1024 + HOST_RESERVE_KB) {
    return freeKb === null ? 'disk_unknown' : 'low_disk'
  }
  return (await host.mayRun()) ? install(host, found) : null
}

async function findOrDownload(): Promise<GuestHelpersFile | GuestHelperSkipReason | null> {
  const present = await findGuestHelpers()
  if (present) {
    return present
  }
  const startedAt = Date.now()
  try {
    const download = downloadGuestHelpers()
    if (!download) {
      return null
    }
    const { downloadedBytes } = await download
    trackGuestHelperOnce('desktop', {
      phase: 'downloaded',
      duration_ms: Date.now() - startedAt,
      bytes: downloadedBytes
    })
  } catch (error) {
    const code = error instanceof BunAotDownloadError ? error.code : null
    if (code === 'aborted') {
      return null
    }
    if (error instanceof BunAotDownloadError && error.httpStatus === 404) {
      return 'not_published'
    }
    console.warn('[guest-helpers] Download failed:', error)
    return code === 'no_space' ? 'download_no_space' : 'download_failed'
  }
  return findGuestHelpers()
}

async function refuseLibc(host: GuestHelpersHost): Promise<GuestHelperSkipReason | null> {
  try {
    const { libc, glibc } = await probeLinuxLibc(
      async (script) => (await runOnHost(host, script)).stdout
    )
    return libc === 'musl' || (glibc && isGlibcBelow(glibc, GLIBC_FLOOR))
      ? 'unsupported_host'
      : null
  } catch (error) {
    if (error instanceof UnidentifiedHostLibcError) {
      return 'unsupported_host'
    }
    throw error
  }
}

async function install(
  host: GuestHelpersHost,
  file: GuestHelpersFile
): Promise<GuestHelperSkipReason | null> {
  const startedAt = Date.now()
  const { code } = await runOnHost(
    host,
    guestHelpersInstallScript({
      homeDir: host.homeDir,
      file,
      token: randomBytes(8).toString('hex')
    }),
    file.path
  )
  if (code === null) {
    // The connection or distro went away, which says nothing about the host.
    return 'connection_lost'
  }
  settled.add(host.key)
  if (code !== 0) {
    const reason = GUEST_HELPERS_INSTALL_FAILURES[code] ?? 'install_failed'
    if (reason === 'checksum_mismatch') {
      await removeGuestHelpers()
    }
    return reason
  }
  installed.add(host.key)
  trackGuestHelperOnce(host.key, {
    phase: 'installed',
    host: host.kind,
    duration_ms: Date.now() - startedAt,
    bytes: file.packedBytes
  })
  return null
}

/** `code` is null when the command did not end by itself. */
export async function runOnHost(
  host: GuestHelpersHost,
  script: string,
  stdinPath?: string
): Promise<{ code: number | null; stdout: string }> {
  const child = await host.run(script)
  let stdout = ''
  child.stdout.on('data', (chunk: Buffer) => {
    stdout = (stdout + chunk.toString('utf8')).slice(-16 * 1024)
  })
  child.stderr.resume()
  const closed = new Promise<number | null>((resolve) => {
    child.on('close', resolve)
    child.on('error', () => resolve(null))
  })
  const timeout = setTimeout(() => child.kill(), stdinPath ? INSTALL_TIMEOUT_MS : PROBE_TIMEOUT_MS)
  try {
    if (stdinPath) {
      const input = Readable.from(halfSpeed(stdinPath), {
        objectMode: false,
        highWaterMark: HALF_SPEED_CHUNK_BYTES
      })
      // A script that refused early closes its input; its exit code has the reason.
      await Promise.race([pipeline(input, child.stdin).catch(() => {}), closed])
      input.destroy()
    } else {
      child.stdin.on('error', () => {})
      child.stdin.end()
    }
    return { code: await closed, stdout }
  } finally {
    clearTimeout(timeout)
  }
}
