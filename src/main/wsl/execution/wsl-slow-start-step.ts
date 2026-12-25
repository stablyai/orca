import { onHostShutdown } from '../../startup/quit/host-shutdown-state'
import { runWslProcess, type WslResult } from './wsl-runner'

const STARTED_LINE = 'ORCA_WSL_STEP_STARTED\n'
// Same wait as the home probe: killing wsl.exe while a distro boots breaks its next calls.
const WSL_START_LIMIT_MS = 60_000

/** Waits out a slow WSL start, then gives the script `timeoutMs`; quitting ends the wait. */
export async function runWslSlowStartStep(spec: {
  distro: string
  script: string
  args: readonly string[]
  timeoutMs: number
  maxOutputBytes: number
}): Promise<WslResult & { startedAfterMs: number | null }> {
  const controller = new AbortController()
  const askedAt = Date.now()
  let startedAfterMs: number | null = null
  let timedOut = false
  let head = ''
  const expire = (): void => {
    timedOut = true
    controller.abort()
  }
  let timer = setTimeout(expire, WSL_START_LIMIT_MS)
  const stopListening = onHostShutdown(() => controller.abort())
  try {
    const result = await runWslProcess({
      ...spec,
      script: `printf '${STARTED_LINE.trimEnd()}\\n' >&2\n${spec.script}`,
      loginPath: 'none',
      timeoutMs: WSL_START_LIMIT_MS + spec.timeoutMs,
      signal: controller.signal,
      onStderr: (chunk) => {
        if (startedAfterMs !== null) {
          return
        }
        head += chunk.toString()
        if (head.includes(STARTED_LINE)) {
          startedAfterMs = Date.now() - askedAt
          clearTimeout(timer)
          timer = setTimeout(expire, spec.timeoutMs)
        }
      }
    })
    return {
      ...result,
      stderr: result.stderr.replace(STARTED_LINE, ''),
      timedOut: timedOut || result.timedOut,
      startedAfterMs
    }
  } finally {
    clearTimeout(timer)
    stopListening()
  }
}
