import { TERMINAL_FIT_RESTORE_DEADLINE_MS } from '../../shared/terminal/viewport/terminal-fit-restore-deadline'
import type { RuntimeTerminalDriverState } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

function boundTerminalFitRestore(pending: Promise<boolean>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), TERMINAL_FIT_RESTORE_DEADLINE_MS)
    timer.unref?.()
  })
  return Promise.race([pending, deadline]).finally(() => clearTimeout(timer))
}

export type RuntimeTerminalFitHandlers = {
  getTerminalFitOverrides(): {
    ptyId: string
    mode: 'mobile-fit' | 'remote-desktop-fit'
    cols: number
    rows: number
  }[]
  getTerminalDrivers(): { ptyId: string; driver: RuntimeTerminalDriverState }[]
  restoreTerminalFit(args: { ptyId: string }): Promise<{ restored: boolean }>
}

/** Shared handlers for terminal fit overrides, active drivers, and desktop fit reclamation. */
export function createRuntimeTerminalFitHandlers(
  runtime: Pick<
    OrcaRuntimeService,
    'getAllTerminalFitOverrides' | 'getAllTerminalDrivers' | 'reclaimTerminalForDesktop'
  >
): RuntimeTerminalFitHandlers {
  const pendingTerminalFitRestores = new Map<string, Promise<boolean>>()

  return {
    getTerminalFitOverrides() {
      const overrides = runtime.getAllTerminalFitOverrides()
      return Array.from(overrides.entries()).map(([ptyId, override]) => ({
        ptyId,
        ...override
      }))
    },

    getTerminalDrivers() {
      const drivers = runtime.getAllTerminalDrivers()
      return Array.from(drivers.entries()).map(([ptyId, driver]) => ({ ptyId, driver }))
    },

    async restoreTerminalFit(args: { ptyId: string }) {
      // Take back input and sizing for desktop (docs/mobile-presence-lock.md).
      // Keep one reclaim per PTY through caller timeouts; retries cannot bypass layout serialization.
      let pending = pendingTerminalFitRestores.get(args.ptyId)
      if (!pending) {
        try {
          let tracked!: Promise<boolean>
          const clearTrackedRestore = (): void => {
            if (pendingTerminalFitRestores.get(args.ptyId) === tracked) {
              pendingTerminalFitRestores.delete(args.ptyId)
            }
          }
          tracked = runtime.reclaimTerminalForDesktop(args.ptyId).then(
            (restored) => {
              clearTrackedRestore()
              return restored
            },
            () => {
              clearTrackedRestore()
              return false
            }
          )
          pending = tracked
          pendingTerminalFitRestores.set(args.ptyId, pending)
        } catch {
          return { restored: false }
        }
      }
      return { restored: await boundTerminalFitRestore(pending) }
    }
  }
}
