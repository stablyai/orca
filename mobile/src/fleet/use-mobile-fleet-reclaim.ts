import { useCallback, useEffect, useRef, useState } from 'react'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { isMobileMethodUnavailableError } from '../transport/rpc/mobile-method-unavailable'
import { RpcRefusedError } from '../transport/rpc/rpc-refused-error'
import {
  readFleetHostReclaimScan,
  readSpaceReclaimApplyResult
} from '../../../src/shared/orchestration/fleet-dashboard/fleet-host-reclaim-contract'
import type {
  SpaceReclaimApplyResult,
  SpaceReclaimCandidate,
  SpaceReclaimScanResult
} from '../../../src/shared/workspace-disk-space/space-reclaim-types'
import { fleetHostReclaimApply, fleetHostReclaimScan } from './fleet-operations'
import { errorMessage } from '../../../src/shared/errors/error-message'

// The host sizes every idle checkout on a first scan; the coordinator waits up to 10 minutes for it.
const SCAN_TIMEOUT_MS = 11 * 60_000
const APPLY_TIMEOUT_MS = 6 * 60_000

/** The host whose space is open; `local` is this coordinator. */
export type FleetReclaimHost = { id: string; name: string }

export type FleetReclaimState =
  | { kind: 'loading' }
  | { kind: 'scanned'; result: SpaceReclaimScanResult }
  /** The host (or the coordinator in between) is too old to free up space from here. */
  | { kind: 'old' }
  | { kind: 'error'; message: string }

const LOADING: FleetReclaimState = { kind: 'loading' }

function messageOf(failure: unknown): string {
  return errorMessage(failure)
}

/** One host's reclaim list, scanned when opened and on pull; removals drop their row. */
export function useMobileFleetReclaim(client: RpcClient | null, host: string | null) {
  const [last, setRead] = useState<{ host: string | null; state: FleetReclaimState }>({
    host: null,
    state: LOADING
  })
  const [refreshing, setRefreshing] = useState(false)
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set())
  const seq = useRef(0)

  const scan = useCallback(async () => {
    if (!client || host === null) {
      return
    }
    const mine = ++seq.current
    let next: FleetReclaimState
    try {
      const reply = readFleetHostReclaimScan(
        fleetHostReclaimScan.interpret(
          await fleetHostReclaimScan.request(client, { host }, { timeoutMs: SCAN_TIMEOUT_MS })
        )
      )
      next =
        reply === null
          ? { kind: 'error', message: 'unreadable' }
          : reply.kind === 'ok'
            ? { kind: 'scanned', result: reply.result }
            : { kind: 'old' }
    } catch (failure) {
      next =
        failure instanceof RpcRefusedError &&
        isMobileMethodUnavailableError(failure.code, failure.message)
          ? { kind: 'old' }
          : { kind: 'error', message: messageOf(failure) }
    }
    if (seq.current === mine) {
      setRead({ host, state: next })
    }
  }, [client, host])

  useEffect(() => {
    setBusyIds(new Set())
    void scan()
  }, [scan])

  const refresh = useCallback(async () => {
    setRefreshing(true)
    try {
      await scan()
    } finally {
      setRefreshing(false)
    }
  }, [scan])

  // The scan the person is looking at: the host applies only that scan's candidates.
  const scanId =
    last.host === host && last.state.kind === 'scanned' ? last.state.result.scanId : null
  const apply = useCallback(
    async (candidate: SpaceReclaimCandidate): Promise<SpaceReclaimApplyResult> => {
      if (!client || host === null || scanId === null) {
        return { ok: false, reason: 'failed', message: '' }
      }
      setBusyIds((ids) => new Set([...ids, candidate.id]))
      let result: SpaceReclaimApplyResult
      try {
        const params = {
          host,
          scanId,
          candidateId: candidate.id,
          ...(candidate.action === 'remove-worktree' && candidate.worktreeId
            ? { worktreeId: candidate.worktreeId }
            : {})
        }
        result = readSpaceReclaimApplyResult(
          fleetHostReclaimApply.interpret(
            await fleetHostReclaimApply.request(client, params, { timeoutMs: APPLY_TIMEOUT_MS })
          )
        ) ?? { ok: false, reason: 'failed', message: 'unreadable' }
      } catch (failure) {
        result = { ok: false, reason: 'failed', message: messageOf(failure) }
      }
      setBusyIds((ids) => new Set([...ids].filter((id) => id !== candidate.id)))
      if (result.ok) {
        setRead((current) =>
          current.host === host && current.state.kind === 'scanned'
            ? {
                host,
                state: {
                  kind: 'scanned',
                  result: {
                    ...current.state.result,
                    candidates: current.state.result.candidates.filter((c) => c.id !== candidate.id)
                  }
                }
              }
            : current
        )
      }
      return result
    },
    [client, host, scanId]
  )

  return {
    state: last.host === host ? last.state : LOADING,
    refreshing,
    refresh,
    busyIds,
    apply
  }
}
