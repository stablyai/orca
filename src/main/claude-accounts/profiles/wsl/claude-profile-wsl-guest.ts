import { readFile } from 'node:fs/promises'
import { toWindowsWslPath } from '#shared/file-access/wsl-paths'
import { runWslProcess, type WslSpec } from '../../../wsl/execution/wsl-runner'
import { describeWslProcessFailure } from '../../../wsl/execution/wsl-process-failure'

/** Read over the share first to avoid a guest process when the pointer is unchanged. */
export async function writePointer(
  distro: string,
  pointer: string,
  home: string,
  requireRunning?: () => Promise<void>
): Promise<void> {
  // Bound share reads so startup publication can fall back to a guest write.
  const current = await Promise.race([
    readFile(toWindowsWslPath(pointer, distro), 'utf8').catch(() => null),
    new Promise<null>((resolve) => setTimeout(resolve, 2_000, null).unref())
  ])
  if (current === home) {
    return
  }
  await requireRunning?.()
  // wsl.exe --exec rejects an empty argument (E_INVALIDARG), and System default writes ''; pass content on stdin.
  await runGuest(distro, {
    // A selection and the push to the distro's host write at once: a shared temp name fails one.
    script:
      'umask 077; mkdir -p -- "${1%/*}" && cat > "$1.$$.tmp" && mv -f -- "$1.$$.tmp" "$1" || { rm -f -- "$1.$$.tmp"; exit 1; }',
    args: [pointer],
    input: home,
    loginPath: 'none'
  })
}

/** A `warnStderr` label logs what a successful step still wrote to stderr. */
export async function runGuest(
  distro: string,
  spec: WslSpec,
  timeoutMs = 15_000,
  warnStderr?: string
): Promise<string> {
  const result = await runWslProcess({ ...spec, distro, timeoutMs, maxOutputBytes: 256 * 1024 })
  if (result.code !== 0 || result.timedOut) {
    throw new Error(`WSL ${distro}: ${describeWslProcessFailure(result)}`)
  }
  if (warnStderr && result.stderr?.trim()) {
    console.warn(`[claude-profile] WSL ${distro} ${warnStderr}: ${result.stderr.trim()}`)
  }
  return result.stdout.trim()
}
