import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { defaultScopeHost } from '@/runtime/hosts/selection/default-creation-host'
import { getActiveWorkspaceOwnerTarget } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { getLocalPreflightContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { localPreflightContextKey } from '@/runtime/hosts/preflight/local-preflight-context-key'
import type { StateCreator } from 'zustand'
import type {
  PreflightRuntimeContext,
  PreflightStatus
} from '../../../../../preload/api/preflight/preflight-api'
import type { AppState } from '../../types'
import type { LocalPreflightContext } from '@/runtime/hosts/preflight/local-preflight-context-cache'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/** The host a preflight answer came from, so a card can save to the host it shows. */
export type PreflightStatusHost = { target: RuntimeClientTarget; followsWorkspace: boolean }

export type PreflightSlice = {
  preflightStatus: PreflightStatus | null
  preflightStatusChecked: boolean
  preflightStatusContextKey: string | null
  preflightStatusLoading: boolean
  preflightStatusError: string | null
  preflightStatusHost: PreflightStatusHost | null

  /** `wakeWslDistro`: a click meant to start the focused workspace's stopped WSL distro. */
  refreshPreflightStatus: (options?: {
    force?: boolean
    wakeWslDistro?: boolean
    userInitiated?: boolean
  }) => Promise<void>
  invalidatePreflightStatus: () => void
}

type PendingPreflight = { key: string; promise: Promise<void>; userInitiated: boolean }
let nonForcedPreflightRequest: PendingPreflight | null = null
let forcedPreflightRequest: (PendingPreflight & { wake: boolean }) | null = null
let latestPreflightRequestId = 0

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Failed to check integrations.'
}

function buildPreflightArgs(
  force: boolean,
  wake: boolean,
  userInitiated: boolean,
  context: LocalPreflightContext
):
  | (PreflightRuntimeContext & {
      force?: boolean
      wakeWslDistro?: boolean
      userInitiated?: boolean
    })
  | undefined {
  const wslDistro = context?.wslDistro
  const wslDefault = context?.wslDefault === true
  const projectRuntime = context?.projectRuntime
  if (!force && !userInitiated && !wslDistro && !wslDefault && !projectRuntime) {
    return undefined
  }
  // Only a focused WSL workspace's own distro may wake; a native workspace wakes nothing.
  const wslWorkspace =
    Boolean(wslDistro) ||
    (projectRuntime?.status === 'resolved' && projectRuntime.runtime.kind === 'wsl')
  return {
    ...(force ? { force: true } : {}),
    ...(userInitiated ? { userInitiated: true } : {}),
    ...(wake && wslWorkspace ? { wakeWslDistro: true } : {}),
    ...(projectRuntime ? { projectRuntime } : {}),
    ...(wslDistro ? { wslDistro } : {}),
    ...(wslDefault ? { wslDefault: true } : {})
  }
}

export const createPreflightSlice: StateCreator<AppState, [], [], PreflightSlice> = (set, get) => ({
  preflightStatus: null,
  preflightStatusChecked: false,
  preflightStatusContextKey: null,
  preflightStatusLoading: false,
  preflightStatusError: null,
  preflightStatusHost: null,

  invalidatePreflightStatus: () => {
    latestPreflightRequestId += 1
    nonForcedPreflightRequest = null
    forcedPreflightRequest = null
    set({
      preflightStatus: null,
      preflightStatusChecked: false,
      preflightStatusContextKey: null,
      preflightStatusLoading: false,
      preflightStatusError: null,
      preflightStatusHost: null
    })
  },

  refreshPreflightStatus: async (options) => {
    const force = options?.force === true
    const wake = options?.wakeWslDistro === true
    const userInitiated = options?.userInitiated === true
    const context = getLocalPreflightContext(get())
    const contextKey = localPreflightContextKey(context)
    if (
      !force &&
      forcedPreflightRequest?.key === contextKey &&
      (!userInitiated || forcedPreflightRequest.userInitiated)
    ) {
      return forcedPreflightRequest.promise
    }
    if (
      !force &&
      nonForcedPreflightRequest?.key === contextKey &&
      (!userInitiated || nonForcedPreflightRequest.userInitiated)
    ) {
      return nonForcedPreflightRequest.promise
    }
    // A background probe in flight may be refused for a stopped distro; a wake must not join it.
    if (
      force &&
      forcedPreflightRequest?.key === contextKey &&
      (forcedPreflightRequest.wake || !wake) &&
      (!userInitiated || forcedPreflightRequest.userInitiated)
    ) {
      return forcedPreflightRequest.promise
    }

    const requestId = ++latestPreflightRequestId
    const contextChanged = get().preflightStatusContextKey !== contextKey
    // Why: the host the context key names: the focused workspace's owner, else the default scope host.
    const workspaceTarget = getActiveWorkspaceOwnerTarget(get())
    const runtimeTarget = workspaceTarget ?? defaultScopeHost(get().settings)
    const statusHost = { target: runtimeTarget, followsWorkspace: workspaceTarget !== null }
    const preflightArgs = buildPreflightArgs(force, wake, userInitiated, context)
    // A background re-ask keeps the shown answer; only a Re-check or a new context shows checking.
    const revalidating =
      !force && !contextChanged && get().preflightStatus !== null && !get().preflightStatusError
    set({
      preflightStatus: contextChanged ? null : get().preflightStatus,
      preflightStatusChecked: contextChanged ? false : get().preflightStatusChecked,
      preflightStatusHost: contextChanged ? null : get().preflightStatusHost,
      preflightStatusLoading: !revalidating,
      preflightStatusError: null
    })

    const localPreflightCheck = window.api?.preflight?.check
    const request = (
      runtimeTarget.kind === 'environment'
        ? callRuntimeRpc<PreflightStatus>(runtimeTarget, 'preflight.check', {
            ...(force ? { force } : {}),
            ...(userInitiated ? { userInitiated: true } : {})
          })
        : localPreflightCheck
          ? localPreflightCheck(preflightArgs)
          : Promise.reject(new Error('Desktop preflight API is unavailable.'))
    )
      .then((status) => {
        if (requestId !== latestPreflightRequestId) {
          return
        }
        set({
          preflightStatus: status,
          preflightStatusChecked: true,
          preflightStatusContextKey: contextKey,
          preflightStatusLoading: false,
          preflightStatusError: null,
          preflightStatusHost: statusHost
        })
      })
      .catch((error) => {
        if (requestId !== latestPreflightRequestId) {
          return
        }
        set({
          preflightStatusChecked: true,
          preflightStatusContextKey: contextKey,
          preflightStatusLoading: false,
          preflightStatusError: getErrorMessage(error),
          preflightStatusHost: statusHost
        })
      })
      .finally(() => {
        if (!force && nonForcedPreflightRequest?.promise === request) {
          nonForcedPreflightRequest = null
        }
        if (force && forcedPreflightRequest?.promise === request) {
          forcedPreflightRequest = null
        }
      })

    if (!force) {
      nonForcedPreflightRequest = { key: contextKey, promise: request, userInitiated }
    } else {
      forcedPreflightRequest = { key: contextKey, promise: request, wake, userInitiated }
    }

    return request
  }
})
