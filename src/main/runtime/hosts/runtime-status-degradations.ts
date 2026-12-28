import { BROWSER_HEADLESS_RUNTIME_CAPABILITY } from '#shared/browser/runtime/browser-runtime-capabilities'
import {
  BROWSER_UNAVAILABLE_ERROR_CODE,
  browserUnavailableMessage
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  type RuntimeDegradation,
  TERMINAL_PERSISTENCE_DEGRADATION_CAPABILITY,
  TERMINAL_PERSISTENCE_UNAVAILABLE_CODE,
  TERMINAL_PERSISTENCE_UNAVAILABLE_MESSAGE
} from '#shared/remote-runtime/protocol/runtime-capability-degradation'
import type { runtimeBrowserUnavailableCause } from '../browser/installation/runtime-browser-commands-factory'
import { runtimeTerminalDegradation } from '../terminal/launch/native-terminal-availability'

type BrowserUnavailableCause = ReturnType<typeof runtimeBrowserUnavailableCause>

const freshLocalPtysPersistentChecks = new WeakMap<object, () => boolean>()

export function setFreshLocalPtysPersistentCheck(
  runtime: object,
  check: (() => boolean) | null
): void {
  if (check) {
    freshLocalPtysPersistentChecks.set(runtime, check)
  } else {
    freshLocalPtysPersistentChecks.delete(runtime)
  }
}

export function buildRuntimeStatusDegradations(
  runtime: object,
  cause: BrowserUnavailableCause | null,
  fallbackPersistentLocalPtys: () => boolean,
  wslProjects: RuntimeDegradation | null,
  newWorkPausedAt: number | null = null
): RuntimeDegradation[] | undefined {
  const terminalDegradation = runtimeTerminalDegradation()
  const persistentPtysUnavailable = !(
    freshLocalPtysPersistentChecks.get(runtime) ?? fallbackPersistentLocalPtys
  )()
  if (
    !cause &&
    !terminalDegradation &&
    !persistentPtysUnavailable &&
    !wslProjects &&
    newWorkPausedAt === null
  ) {
    return undefined
  }
  const degradations: RuntimeDegradation[] = []
  if (newWorkPausedAt !== null) {
    degradations.push({
      code: 'new_work_paused',
      capability: 'host.newWork',
      message: `new work is paused since ${new Date(newWorkPausedAt).toLocaleString()}; lift it with orca host resume`
    })
  }
  if (cause) {
    degradations.push({
      code: BROWSER_UNAVAILABLE_ERROR_CODE,
      capability: BROWSER_HEADLESS_RUNTIME_CAPABILITY,
      message: browserUnavailableMessage(cause.reason, cause.detail),
      reason: cause.reason,
      ...(cause.detail ? { detail: cause.detail } : {})
    })
  }
  if (terminalDegradation) {
    degradations.push(terminalDegradation)
  }
  // Hosts that never wire this check default to true and claim nothing.
  if (persistentPtysUnavailable) {
    degradations.push({
      code: TERMINAL_PERSISTENCE_UNAVAILABLE_CODE,
      capability: TERMINAL_PERSISTENCE_DEGRADATION_CAPABILITY,
      message: TERMINAL_PERSISTENCE_UNAVAILABLE_MESSAGE
    })
  }
  if (wslProjects) {
    degradations.push(wslProjects)
  }
  return degradations
}
