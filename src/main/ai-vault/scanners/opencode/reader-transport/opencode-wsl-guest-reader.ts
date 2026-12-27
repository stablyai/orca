/** Finds out whether a distro's databases can be read by Orca's Bun program instead of Node. */
import { GUEST_READER_NAME } from '#shared/runtime/guest-program'
import { startGuestTask } from '../../../../wsl/guest-program/guest-program-task'
import { wslGuestHelpersHost } from '../../../../wsl/guest-program/wsl-guest-program-host'
import type { WslResult, WslSpec } from '../../../../wsl/execution/wsl-runner'
import type { OpenCodeWslRuntime } from './session-scanner-opencode-wsl-runtime'

export type GuestReaderCheck = {
  /** Null when Node has to read. */
  runtime: OpenCodeWslRuntime | null
  usedNode(durationMs: number): void
}

/** Null, without a wait, when the switch is off. */
export async function checkGuestReader(
  distro: string,
  run: (spec: WslSpec) => Promise<WslResult>
): Promise<GuestReaderCheck | null> {
  const pending = startGuestTask(wslGuestHelpersHost(distro), 'opencode-reader-check')
  if (!pending) {
    return null
  }
  const launch = await pending
  const usedNode = (durationMs: number): void => launch.usedCurrent({ ok: true, durationMs })
  const hang = new AbortController()
  const attempt = launch.attempt(() => hang.abort())
  if (!attempt) {
    return { runtime: null, usedNode }
  }
  const result = await run({
    program: 'sh',
    args: ['-c', attempt.script],
    loginPath: 'none',
    onStdout: attempt.read,
    signal: hang.signal
  })
  const code = result.timedOut ? null : result.code
  const executable = result.stdout.trimEnd().split('\n').at(-1) ?? ''
  const ok = code === 0 && executable.startsWith('/')
  await attempt.end({ code, ok })
  return {
    runtime: ok
      ? { distro, executable, readerPath: GUEST_READER_NAME, isGuestProgram: true }
      : null,
    usedNode
  }
}
