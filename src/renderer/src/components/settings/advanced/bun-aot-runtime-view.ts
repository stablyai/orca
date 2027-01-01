import type { BunAotRuntimeStatus } from '#shared/runtime/bun-aot-runtime-contract'
import type { GlobalSettings } from '#shared/settings/global-settings-types'

export type BunAotRuntimeView = {
  killSwitched: boolean
  disabledAfterFailure: boolean
  bundled: boolean
  /** The user or the rollout wants it, and no safety stop holds it back. */
  enabled: boolean
  busy: boolean
  restartPending: boolean
  /** A safety stop holds back a runtime that would otherwise be used. */
  canStayOnStandard: boolean
  /** Retrying saves the choice, unless only the rollout turned it on. */
  retryPersistsOptIn: boolean
  downloadError: string | null
}

/** What the setting shows for the saved choice and the runtime's own state. */
export function describeBunAotRuntime(
  settings: GlobalSettings,
  status: BunAotRuntimeStatus | null,
  activeInSession: boolean
): BunAotRuntimeView {
  const killSwitched = status?.killSwitched === true
  const disabledAfterFailure = status?.disabledAfterFailure === true
  const optedIn = settings.experimentalBunAotRuntime === true
  const optedOut = settings.experimentalBunAotRuntimeOptOut === true
  const enrolled = status?.enrolledByRollout === true
  const enabled = !killSwitched && !disabledAfterFailure && !optedOut && (optedIn || enrolled)
  const state = status?.state
  return {
    killSwitched,
    disabledAfterFailure,
    bundled: status?.bundled === true,
    enabled,
    busy: state === 'downloading' || state === 'stalled' || state === 'verifying',
    restartPending: enabled ? !activeInSession && state === 'ready' : activeInSession,
    canStayOnStandard:
      !optedOut && (killSwitched || (disabledAfterFailure && (optedIn || enrolled))),
    retryPersistsOptIn: optedIn || !enrolled,
    downloadError: enabled && !activeInSession && state === 'error' ? (status?.error ?? null) : null
  }
}
