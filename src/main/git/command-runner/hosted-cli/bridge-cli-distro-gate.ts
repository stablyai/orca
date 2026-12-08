import { createAbortError } from '../process-capture/abort-error'

// Why: each legacy-bridge wsl.exe leaks a wslhost.exe (#53572), so cap gh/glab per distro; delete with the bridge.
export const BRIDGE_CLI_DISTRO_CAP = 2

type Gate = { active: number; waiters: (() => void)[] }
const gates = new Map<string, Gate>()

type GatedCommand = { binary: string; wsl: { distro: string } | null }
type GateOptions = {
  signal?: AbortSignal
  /** The caller's deadline; time spent queued counts toward it. */
  timeoutMs: number
  /** Writes (a user's `gh pr create`) queue ahead of background reads. */
  urgent?: boolean
}

// A queued call needs this much of its deadline left to be worth a wsl.exe launch.
export const BRIDGE_CLI_MIN_LAUNCH_BUDGET_MS = 1_500

function queueTimeoutError(command: GatedCommand): Error {
  // Same plain error the capture raises at its deadline; callers match on the message.
  return new Error(`${command.binary} timed out.`)
}

function waitForSlot(gate: Gate, command: GatedCommand, options: GateOptions): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(createAbortError())
      return
    }
    const leave = (error: Error): void => {
      const index = gate.waiters.indexOf(admit)
      if (index !== -1) {
        gate.waiters.splice(index, 1)
      }
      cleanup()
      reject(error)
    }
    const onAbort = (): void => leave(createAbortError())
    const deadline = setTimeout(() => leave(queueTimeoutError(command)), options.timeoutMs)
    const cleanup = (): void => {
      clearTimeout(deadline)
      options.signal?.removeEventListener('abort', onAbort)
    }
    const admit = (): void => {
      cleanup()
      resolve()
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })
    if (options.urgent) {
      gate.waiters.unshift(admit)
    } else {
      gate.waiters.push(admit)
    }
  })
}

/** Runs `run` at once off the bridge; bridge calls wait for one of the distro's slots. `run`
 *  receives what is left of the caller's deadline after any queue wait. */
export async function withBridgeCliDistroSlot<T>(
  command: GatedCommand,
  options: GateOptions,
  run: (remainingMs: number) => Promise<T>
): Promise<T> {
  const distro = command.wsl?.distro
  if (!distro) {
    return run(options.timeoutMs)
  }
  const startedAt = Date.now()
  const key = distro.toLowerCase()
  const gate = gates.get(key) ?? { active: 0, waiters: [] }
  gates.set(key, gate)
  const queued = gate.active >= BRIDGE_CLI_DISTRO_CAP
  if (queued) {
    await waitForSlot(gate, command, options)
  } else {
    gate.active++
  }
  try {
    const remainingMs = options.timeoutMs - (Date.now() - startedAt)
    // A launch with a sliver of deadline left would only add a leaked wslhost.exe.
    if (queued && remainingMs < BRIDGE_CLI_MIN_LAUNCH_BUDGET_MS) {
      throw queueTimeoutError(command)
    }
    return await run(Math.max(1, remainingMs))
  } finally {
    // Hand the slot straight to the next waiter so a new arrival cannot take it in between.
    const next = gate.waiters.shift()
    if (next) {
      next()
    } else if (--gate.active === 0) {
      gates.delete(key)
    }
  }
}
