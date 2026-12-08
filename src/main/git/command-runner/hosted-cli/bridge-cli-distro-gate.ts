import { createAbortError } from '../process-capture/abort-error'

// Why: each legacy-bridge wsl.exe leaks a wslhost.exe (#53572), so cap gh/glab per distro; delete with the bridge.
export const BRIDGE_CLI_DISTRO_CAP = 2

type Gate = { active: number; waiters: (() => void)[] }
const gates = new Map<string, Gate>()

/** Runs `run` immediately for non-bridge calls; bridge calls wait for one of the distro's slots. */
export async function withBridgeCliDistroSlot<T>(
  distro: string | undefined,
  signal: AbortSignal | undefined,
  run: () => Promise<T>
): Promise<T> {
  if (!distro) {
    return run()
  }
  const key = distro.toLowerCase()
  const gate = gates.get(key) ?? { active: 0, waiters: [] }
  gates.set(key, gate)
  if (gate.active >= BRIDGE_CLI_DISTRO_CAP) {
    await new Promise<void>((resolve, reject) => {
      const onAbort = (): void => {
        const index = gate.waiters.indexOf(admit)
        if (index !== -1) {
          gate.waiters.splice(index, 1)
        }
        reject(createAbortError())
      }
      const admit = (): void => {
        signal?.removeEventListener('abort', onAbort)
        resolve()
      }
      if (signal?.aborted) {
        reject(createAbortError())
        return
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      gate.waiters.push(admit)
    })
  } else {
    gate.active++
  }
  try {
    return await run()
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
