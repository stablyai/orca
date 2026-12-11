import { runProcess } from '@orca/process-host'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { buildWslExecArgs } from '../../../shared/shell/wsl/wsl-login-shell-command'
import { parseWslUncPath, toWindowsWslPath } from '../../../shared/file-access/wsl-paths'
import { resolveWslInteropSpawnCwdAsync } from '../execution/wsl-interop-spawn-directory'
import { wslExeStdout } from '../execution/wsl-exe-process'
import { blockedWslDistroForPath } from '../filesystem/wsl-unc-access-gate'

const PROBE_TIMEOUT_MS = 10_000
const CACHE_TTL_MS = 5 * 60_000
const FAILED_RETRY_MS = 60_000

const cache = new Map<string, { value: string | null; expiresAt: number }>()
const inFlight = new Map<string, Promise<string | null>>()
const listeners = new Set<() => void>()

class WslTraeProbeBlockedError extends Error {}

type ProbeOutcome = { ok: true; value: string } | { ok: false }

/** Discovery refreshes its Trae roots after an asynchronous guest probe changes them. */
export function onWslTraeSessionsDirsChanged(listener: () => void): void {
  listeners.add(listener)
}

const TRAE_SESSIONS_COMMAND = [
  'if [ -n "${TRAECLI_HOME:-}" ]; then',
  '  printf "%s/sessions" "$TRAECLI_HOME"',
  'elif [ -n "${TRAE_HOME:-}" ]; then',
  '  printf "%s/cli/sessions" "$TRAE_HOME"',
  'else',
  '  printf "%s/.trae/cli/sessions" "$HOME"',
  'fi'
].join('\n')

async function runProbeShell(distro: string, shell: 'bash' | 'sh'): Promise<string> {
  if (await blockedWslDistroForPath('', distro)) {
    throw new WslTraeProbeBlockedError()
  }
  return wslExeStdout(
    await runProcess({
      program: windowsSystem32Binary('wsl.exe'),
      args: buildWslExecArgs(distro, [shell, '-lc', TRAE_SESSIONS_COMMAND]),
      cwd: await resolveWslInteropSpawnCwdAsync(),
      timeoutMs: PROBE_TIMEOUT_MS,
      captureStdoutAsBytes: true
    })
  )
}

function probeValue(output: string, distro: string): string | null {
  const linuxPath = output.trim().split('\n').pop()?.trim()
  return linuxPath?.startsWith('/') ? toWindowsWslPath(linuxPath, distro) : null
}

async function attemptProbe(distro: string): Promise<ProbeOutcome> {
  for (const shell of ['bash', 'sh'] as const) {
    try {
      const value = probeValue(await runProbeShell(distro, shell), distro)
      if (value) {
        return { ok: true, value }
      }
    } catch (error) {
      if (error instanceof WslTraeProbeBlockedError) {
        return { ok: false }
      }
    }
  }
  return { ok: false }
}

async function probe(distro: string): Promise<string | null> {
  const key = distro.toLowerCase()
  const cached = cache.get(key)
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value
  }
  const pending = inFlight.get(key)
  if (pending) {
    return pending
  }
  const previous = cached?.value ?? null
  const pendingProbe = (async () => {
    try {
      const outcome = await attemptProbe(distro)
      const value = outcome.ok ? outcome.value : previous
      cache.set(key, {
        value,
        expiresAt: Date.now() + (outcome.ok ? CACHE_TTL_MS : FAILED_RETRY_MS)
      })
      return value
    } finally {
      inFlight.delete(key)
    }
  })()
  inFlight.set(key, pendingProbe)
  const value = await pendingProbe
  if (previous !== value) {
    for (const listener of listeners) {
      try {
        listener()
      } catch {
        // A failed refresh must not break the probe that notified it.
      }
    }
  }
  return value
}

/** Guest Trae session roots that honor TRAECLI_HOME/TRAE_HOME inside running WSL distros. */
export async function resolveWslTraeSessionsDirs(homeDirs: readonly string[]): Promise<string[]> {
  if (process.platform !== 'win32') {
    return []
  }
  const roots = await Promise.all([...distrosOf(homeDirs).values()].map(probe))
  return [...new Set(roots.filter((root): root is string => root !== null))]
}

/** Last known roots immediately; a miss probes in the background and refreshes discovery later. */
export function cachedWslTraeSessionsDirs(homeDirs: readonly string[]): string[] {
  if (process.platform !== 'win32') {
    return []
  }
  const roots: string[] = []
  for (const [key, distro] of distrosOf(homeDirs)) {
    const cached = cache.get(key)
    if (cached?.value) {
      roots.push(cached.value)
    }
    if (!cached || cached.expiresAt <= Date.now()) {
      void probe(distro).catch(() => {})
    }
  }
  return [...new Set(roots)]
}

function distrosOf(homeDirs: readonly string[]): Map<string, string> {
  const distros = new Map<string, string>()
  for (const home of homeDirs) {
    const parsed = parseWslUncPath(home)
    if (parsed) {
      distros.set(parsed.distro.toLowerCase(), parsed.distro)
    }
  }
  return distros
}
