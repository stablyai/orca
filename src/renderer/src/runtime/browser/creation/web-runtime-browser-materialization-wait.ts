import { useAppStore } from '../../../store/index'
import { hasMaterializedWebRuntimeBrowserPage } from './web-runtime-browser-materialization'
import { refreshWebRuntimeSessionTabsSnapshot } from '../../web-session-tabs-sync/inventory/web-runtime-session-snapshot'

const PAGE_MATERIALIZATION_TIMEOUT_MS = 8_000

/**
 * Confirms the created page landed in the client mirror, waiting briefly when the snapshot
 * has not caught up yet. Older hosts may create without group targeting; the live tab is
 * retained even in the wrong split.
 */
export async function confirmWebRuntimeBrowserPageMaterialized(args: {
  environmentId: string
  worktreeId: string
  remotePageId: string
  expectedPairingRevision: number | undefined
  resolveExpectedGroupId: () => string | undefined
  signal: AbortSignal
}): Promise<boolean> {
  try {
    await refreshWebRuntimeSessionTabsSnapshot(args.environmentId, args.worktreeId, {
      expectedEnvironmentPairingRevision: args.expectedPairingRevision,
      acceptCurrentSnapshot: true,
      afterCurrentInFlight: true,
      errorMode: 'throw'
    })
  } catch (error) {
    if (
      !hasMaterializedWebRuntimeBrowserPage(
        useAppStore.getState(),
        args.environmentId,
        args.worktreeId,
        args.remotePageId,
        args.resolveExpectedGroupId()
      )
    ) {
      throw error
    }
  }
  args.signal.throwIfAborted()
  const expectedGroupId = args.resolveExpectedGroupId()
  let materialized = hasMaterializedWebRuntimeBrowserPage(
    useAppStore.getState(),
    args.environmentId,
    args.worktreeId,
    args.remotePageId,
    expectedGroupId
  )
  if (!materialized) {
    materialized = await waitForWebRuntimeBrowserPageMaterialization({
      environmentId: args.environmentId,
      worktreeId: args.worktreeId,
      remotePageId: args.remotePageId,
      signal: args.signal,
      ...(expectedGroupId ? { expectedGroupId } : {})
    })
    args.signal.throwIfAborted()
  }
  if (!materialized && expectedGroupId) {
    materialized = hasMaterializedWebRuntimeBrowserPage(
      useAppStore.getState(),
      args.environmentId,
      args.worktreeId,
      args.remotePageId
    )
    if (materialized) {
      console.warn(
        '[web-runtime-session] created browser tab landed outside the requested group:',
        expectedGroupId
      )
    }
  }
  return materialized
}

export function waitForWebRuntimeBrowserPageMaterialization(args: {
  environmentId: string
  worktreeId: string
  remotePageId: string
  expectedGroupId?: string
  signal?: AbortSignal
}): Promise<boolean> {
  if (args.signal?.aborted) {
    return Promise.resolve(false)
  }
  const hasMaterialized = (state = useAppStore.getState()): boolean =>
    hasMaterializedWebRuntimeBrowserPage(
      state,
      args.environmentId,
      args.worktreeId,
      args.remotePageId,
      args.expectedGroupId
    )
  if (hasMaterialized()) {
    return Promise.resolve(true)
  }
  return new Promise((resolve) => {
    let settled = false
    let timeout: ReturnType<typeof setTimeout> | undefined
    let unsubscribe: (() => void) | undefined
    const finish = (materialized: boolean): void => {
      if (settled) {
        return
      }
      settled = true
      if (timeout) {
        clearTimeout(timeout)
      }
      args.signal?.removeEventListener('abort', onAbort)
      unsubscribe?.()
      resolve(materialized)
    }
    const onAbort = () => finish(false)
    args.signal?.addEventListener('abort', onAbort, { once: true })
    unsubscribe = useAppStore.subscribe((state) => {
      if (hasMaterialized(state)) {
        finish(true)
      }
    })
    if (settled) {
      unsubscribe()
      return
    }
    timeout = setTimeout(() => finish(false), PAGE_MATERIALIZATION_TIMEOUT_MS)
    if (hasMaterialized()) {
      finish(true)
    }
  })
}
