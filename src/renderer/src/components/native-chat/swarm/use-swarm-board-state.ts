import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { subscribeRuntimeRpc } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import type {
  AntigravitySwarmMemberTranscriptResult,
  AntigravitySwarmReadResult,
  SwarmSnapshot,
  SwarmTarget
} from '../../../../../shared/antigravity-swarm/antigravity-swarm-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { applySwarmDelta, prependEarlierMessages } from './swarm-board-model'
import {
  clearSwarmFrameCache,
  createSwarmFrameCache,
  fetchSwarmFrameDataUrl
} from './swarm-frame-loader'
import {
  isSwarmDismissedError,
  isSwarmMethodNotFound,
  isSwarmStreamEvent,
  readEarlierSwarmMessagesRpc,
  readSwarmMemberTranscriptRpc,
  readSwarmRpc,
  runWithPendingFlag,
  SWARM_DEFAULT_TAIL,
  SWARM_UNAVAILABLE_ERROR,
  swarmTargetKey
} from './swarm-rpc-client'

export type UseSwarmBoardStateOptions = {
  target: SwarmTarget | null
  enabled?: boolean
  runtimeTarget?: RuntimeClientTarget
}

export type UseSwarmBoardStateResult = {
  snapshot: SwarmSnapshot | null
  hasSwarm: boolean
  isLoading: boolean
  error: string | null
  hasMoreMessages: boolean
  isLoadingMoreMessages: boolean
  loadOlderMessages: (fromSeq?: number) => Promise<void>
  refresh: () => Promise<void>
  loadMemberTranscript: (
    memberName: string,
    beforeStep?: number
  ) => Promise<AntigravitySwarmMemberTranscriptResult>
  loadFrameDataUrl: (framePath: string) => Promise<string | null>
}

const FALLBACK_POLL_MS = 3_000
const LOCAL_RUNTIME_TARGET: RuntimeClientTarget = { kind: 'local' }

export function useSwarmBoardState(options: UseSwarmBoardStateOptions): UseSwarmBoardStateResult {
  const { target, enabled = true } = options
  const runtimeTarget = options.runtimeTarget ?? LOCAL_RUNTIME_TARGET
  const key = swarmTargetKey(target, runtimeTarget)

  const [snapshot, setSnapshot] = useState<SwarmSnapshot | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [isLoadingMoreMessages, setIsLoadingMoreMessages] = useState(false)

  const snapshotRef = useRef<SwarmSnapshot | null>(null)
  const unsupportedRef = useRef(false)
  const frameCacheRef = useRef(createSwarmFrameCache())
  const targetRef = useRef<SwarmTarget | null>(target)
  const runtimeTargetRef = useRef<RuntimeClientTarget>(runtimeTarget)

  useEffect(() => {
    targetRef.current = target
    runtimeTargetRef.current = runtimeTarget
  }, [runtimeTarget, target])

  const commitSnapshot = useCallback((next: SwarmSnapshot | null) => {
    snapshotRef.current = next
    setSnapshot(next)
  }, [])

  const applyReadResult = useCallback(
    (result: AntigravitySwarmReadResult) => {
      if (!result.ok) {
        if (isSwarmDismissedError(result.error)) {
          commitSnapshot(null)
          setError(null)
        } else {
          setError(result.error)
        }
        return
      }
      setError(null)
      if (result.status === 'none') {
        commitSnapshot(null)
      } else if (result.status === 'snapshot' && result.snapshot) {
        commitSnapshot(result.snapshot)
      } else if (result.status === 'delta' && result.delta) {
        const current = snapshotRef.current
        if (current && current.rosterKey === result.delta.rosterKey) {
          commitSnapshot(applySwarmDelta(current, result.delta))
        }
      }
    },
    [commitSnapshot]
  )

  const readOnce = useCallback(
    async (forceFull: boolean) => {
      const activeTarget = targetRef.current
      if (!activeTarget || unsupportedRef.current) {
        return
      }
      try {
        const result = await readSwarmRpc(
          runtimeTargetRef.current,
          activeTarget,
          snapshotRef.current,
          forceFull
        )
        applyReadResult(result)
      } catch (err) {
        if (isSwarmMethodNotFound(err)) {
          unsupportedRef.current = true
          commitSnapshot(null)
          setError(null)
          return
        }
        setError(err instanceof Error ? err.message : SWARM_UNAVAILABLE_ERROR)
      }
    },
    [applyReadResult, commitSnapshot]
  )

  useEffect(() => {
    unsupportedRef.current = false
    clearSwarmFrameCache(frameCacheRef.current)
    commitSnapshot(null)
    setError(null)
    if (!enabled || !target) {
      setIsLoading(false)
      return undefined
    }
    let cancelled = false
    let unsubscribe: (() => void) | null = null
    let stopFallbackPoll: (() => void) | null = null

    const startFallbackPolling = (): void => {
      if (cancelled || unsupportedRef.current || stopFallbackPoll !== null) {
        return
      }
      void readOnce(true).finally(() => {
        if (!cancelled) {
          setIsLoading(false)
        }
      })
      stopFallbackPoll = installWindowVisibilityInterval({
        intervalMs: FALLBACK_POLL_MS,
        slowWhileUnfocused: true,
        run: () => !cancelled && !unsupportedRef.current && void readOnce(false),
        runOnVisible: () => !cancelled && !unsupportedRef.current && void readOnce(true)
      })
    }

    const handleUnavailable = (err: unknown): void => {
      if (cancelled) {
        return
      }
      if (isSwarmMethodNotFound(err)) {
        unsupportedRef.current = true
        commitSnapshot(null)
        setError(null)
        setIsLoading(false)
        return
      }
      startFallbackPolling()
    }

    setIsLoading(true)
    void subscribeRuntimeRpc(
      runtimeTarget,
      'antigravitySwarm.subscribe',
      { target, tail: SWARM_DEFAULT_TAIL },
      {
        onEvent: (raw) => {
          if (cancelled || !isSwarmStreamEvent(raw)) {
            return
          }
          setIsLoading(false)
          if (raw.type === 'none') {
            commitSnapshot(null)
            setError(null)
          } else if (raw.type === 'snapshot') {
            commitSnapshot(raw.snapshot)
            setError(null)
          } else if (raw.type === 'delta') {
            const current = snapshotRef.current
            if (current && current.rosterKey === raw.rosterKey) {
              commitSnapshot(applySwarmDelta(current, raw.delta))
            } else {
              void readOnce(true)
            }
            setError(null)
          } else if (isSwarmDismissedError(raw.reason)) {
            commitSnapshot(null)
            setError(null)
          } else {
            setError(raw.reason)
          }
        },
        onError: handleUnavailable,
        onClose: () => !cancelled && !unsupportedRef.current && startFallbackPolling()
      }
    )
      .then((handle) => {
        if (cancelled) {
          handle.unsubscribe()
        } else {
          unsubscribe = handle.unsubscribe
        }
      })
      .catch(handleUnavailable)

    return () => {
      cancelled = true
      stopFallbackPoll?.()
      unsubscribe?.()
    }
  }, [commitSnapshot, enabled, key, readOnce, runtimeTarget, target])

  const refresh = useCallback(async () => {
    if (!targetRef.current || unsupportedRef.current) {
      return
    }
    await runWithPendingFlag(setIsLoading, () => readOnce(true))
  }, [readOnce])

  const loadOlderMessages = useCallback(
    async (fromSeq?: number) => {
      const activeTarget = targetRef.current
      const current = snapshotRef.current
      if (
        !activeTarget ||
        !current ||
        current.messagesOffset <= 0 ||
        current.messages.length === 0
      ) {
        return
      }
      await runWithPendingFlag(setIsLoadingMoreMessages, async () => {
        const result = await readEarlierSwarmMessagesRpc(
          runtimeTargetRef.current,
          activeTarget,
          current,
          fromSeq
        )
        if (result.ok) {
          if (result.stale) {
            await readOnce(true)
            return
          }
          const latest = snapshotRef.current
          if (latest && latest.rosterKey === result.rosterKey) {
            commitSnapshot(prependEarlierMessages(latest, result))
          }
        }
      })
    },
    [commitSnapshot, readOnce]
  )

  const loadMemberTranscript = useCallback(
    async (
      memberName: string,
      beforeStep?: number
    ): Promise<AntigravitySwarmMemberTranscriptResult> => {
      const activeTarget = targetRef.current
      if (!activeTarget || unsupportedRef.current) {
        return { ok: false, error: SWARM_UNAVAILABLE_ERROR }
      }
      return readSwarmMemberTranscriptRpc(
        runtimeTargetRef.current,
        activeTarget,
        memberName,
        beforeStep
      )
    },
    []
  )

  const loadFrameDataUrl = useCallback(async (framePath: string): Promise<string | null> => {
    const activeTarget = targetRef.current
    if (!activeTarget || unsupportedRef.current) {
      return null
    }
    return fetchSwarmFrameDataUrl(
      frameCacheRef.current,
      runtimeTargetRef.current,
      activeTarget,
      framePath
    )
  }, [])

  const hasMoreMessages = useMemo(
    () => (snapshot ? snapshot.messagesOffset > 0 : false),
    [snapshot]
  )

  return {
    snapshot,
    hasSwarm: snapshot !== null,
    isLoading,
    error,
    hasMoreMessages,
    isLoadingMoreMessages,
    loadOlderMessages,
    refresh,
    loadMemberTranscript,
    loadFrameDataUrl
  }
}
