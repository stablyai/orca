import { createAbortError } from '../process-capture/abort-error'

// Why: each legacy-bridge wsl.exe leaks a wslhost.exe (#53572), so cap gh/glab per distro; delete with the bridge.
export const BRIDGE_CLI_DISTRO_CAP = 2

type Waiter = { admit: () => void; urgent: boolean }
type Gate = { active: number; waiters: Waiter[] }
const gates = new Map<string, Gate>()

type GatedCommand = { binary: string; wsl: { distro: string } | null }
type GateOptions = {
  signal?: AbortSignal
  /** The caller's deadline. Writes count queue time toward it; reads start it at launch. */
  timeoutMs: number
  /** Writes (a user's `gh pr create`) queue ahead of reads and keep their deadline while queued. */
  urgent?: boolean
}

// A queued call needs this much of its deadline left to be worth a wsl.exe launch.
export const BRIDGE_CLI_MIN_LAUNCH_BUDGET_MS = 1_500

function notStartedError(command: GatedCommand): Error {
  // Not "timed out": the command never ran, so creation flows must not report "may have completed".
  return new Error(`${command.binary} didn't start: WSL is busy. Try again.`)
}

function waitForSlot(gate: Gate, command: GatedCommand, options: GateOptions): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(createAbortError())
      return
    }
    const leave = (error: Error): void => {
      const index = gate.waiters.indexOf(waiter)
      if (index !== -1) {
        gate.waiters.splice(index, 1)
      }
      cleanup()
      reject(error)
    }
    const onAbort = (): void => leave(createAbortError())
    // Reads never time out in the queue: a refocus burst would otherwise fail and back off the
    // last polls, while each running call stays bounded by its own deadline.
    const deadline = options.urgent
      ? setTimeout(() => leave(notStartedError(command)), options.timeoutMs)
      : undefined
    const cleanup = (): void => {
      clearTimeout(deadline)
      options.signal?.removeEventListener('abort', onAbort)
    }
    const admit = (): void => {
      cleanup()
      resolve()
    }
    const waiter: Waiter = { admit, urgent: options.urgent === true }
    options.signal?.addEventListener('abort', onAbort, { once: true })
    // Writes go after earlier writes but before every read, so writes stay first-in, first-out.
    const firstRead = waiter.urgent ? gate.waiters.findIndex((w) => !w.urgent) : -1
    gate.waiters.splice(firstRead === -1 ? gate.waiters.length : firstRead, 0, waiter)
  })
}

// Off the bridge `run` starts at once; bridge calls wait for a slot, and `run` gets the deadline left.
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
    const remainingMs = options.urgent
      ? options.timeoutMs - (Date.now() - startedAt)
      : options.timeoutMs
    // A launch with a sliver of deadline left would only add a leaked wslhost.exe.
    if (queued && remainingMs < BRIDGE_CLI_MIN_LAUNCH_BUDGET_MS) {
      throw notStartedError(command)
    }
    return await run(Math.max(1, remainingMs))
  } finally {
    // Hand the slot straight to the next waiter so a new arrival cannot take it in between.
    const next = gate.waiters.shift()
    if (next) {
      next.admit()
    } else if (--gate.active === 0) {
      gates.delete(key)
    }
  }
}
