import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { subscribeRuntimeRpc } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import type {
  AntigravitySwarmMemberTranscriptResult,
  SwarmSnapshot,
  SwarmTarget
} from '../../../../../shared/antigravity-swarm/antigravity-swarm-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  clearSwarmFrameCache,
  createSwarmFrameCache,
  fetchSwarmFrameDataUrl
} from './swarm-frame-loader'
import {
  applySwarmReadOutcome,
  applySwarmStreamEvent,
  isSwarmMethodNotFound,
  isSwarmStreamEvent,
  loadEarlierSwarmMessagesPages,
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
  const targetGenerationRef = useRef(0)
  const observationSeqRef = useRef(0)
  const readRequestIdRef = useRef(0)
  const refreshRequestIdRef = useRef(0)

  useEffect(() => {
    targetRef.current = target
    runtimeTargetRef.current = runtimeTarget
  }, [runtimeTarget, target])

  const commitSnapshot = useCallback((next: SwarmSnapshot | null) => {
    snapshotRef.current = next
    setSnapshot(next)
  }, [])

  const readOnce = useCallback(
    async (forceFull: boolean, expectedGeneration?: number) => {
      const generation = expectedGeneration ?? targetGenerationRef.current
      const activeTarget = targetRef.current
      if (!activeTarget || unsupportedRef.current || targetGenerationRef.current !== generation) {
        return
      }
      const requestId = ++readRequestIdRef.current
      const startObservation = observationSeqRef.current
      const ownsState = (): boolean =>
        targetGenerationRef.current === generation &&
        readRequestIdRef.current === requestId &&
        observationSeqRef.current === startObservation
      try {
        const result = await readSwarmRpc(
          runtimeTargetRef.current,
          activeTarget,
          snapshotRef.current,
          forceFull
        )
        if (!ownsState()) {
          return
        }
        observationSeqRef.current += 1
        applySwarmReadOutcome(result, snapshotRef.current, commitSnapshot, setError)
      } catch (err) {
        if (!ownsState()) {
          return
        }
        observationSeqRef.current += 1
        if (isSwarmMethodNotFound(err)) {
          unsupportedRef.current = true
          commitSnapshot(null)
          setError(null)
          return
        }
        setError(err instanceof Error ? err.message : SWARM_UNAVAILABLE_ERROR)
      }
    },
    [commitSnapshot]
  )

  useEffect(() => {
    const generation = ++targetGenerationRef.current
    observationSeqRef.current += 1
    readRequestIdRef.current += 1
    unsupportedRef.current = false
    clearSwarmFrameCache(frameCacheRef.current)
    commitSnapshot(null)
    setError(null)
    setIsLoadingMoreMessages(false)
    if (!enabled || !target) {
      setIsLoading(false)
      return () => {
        targetGenerationRef.current += 1
      }
    }
    let cancelled = false
    let unsubscribe: (() => void) | null = null
    let stopFallbackPoll: (() => void) | null = null

    const isCurrent = (): boolean => !cancelled && targetGenerationRef.current === generation

    const startFallbackPolling = (): void => {
      if (!isCurrent() || unsupportedRef.current || stopFallbackPoll !== null) {
        return
      }
      void readOnce(true, generation).finally(() => {
        if (isCurrent()) {
          setIsLoading(false)
        }
      })
      stopFallbackPoll = installWindowVisibilityInterval({
        intervalMs: FALLBACK_POLL_MS,
        slowWhileUnfocused: true,
        run: () => isCurrent() && !unsupportedRef.current && void readOnce(false, generation),
        runOnVisible: () =>
          isCurrent() && !unsupportedRef.current && void readOnce(true, generation)
      })
    }

    const handleUnavailable = (err: unknown): void => {
      if (!isCurrent()) {
        return
      }
      if (isSwarmMethodNotFound(err)) {
        observationSeqRef.current += 1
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
          if (!isCurrent() || !isSwarmStreamEvent(raw)) {
            return
          }
          observationSeqRef.current += 1
          setIsLoading(false)
          applySwarmStreamEvent(raw, snapshotRef.current, commitSnapshot, setError, () => {
            void readOnce(true, generation)
          })
        },
        onError: handleUnavailable,
        onClose: () => isCurrent() && !unsupportedRef.current && startFallbackPolling()
      }
    )
      .then((handle) => {
        if (!isCurrent()) {
          handle.unsubscribe()
        } else {
          unsubscribe = handle.unsubscribe
        }
      })
      .catch(handleUnavailable)

    return () => {
      cancelled = true
      targetGenerationRef.current += 1
      stopFallbackPoll?.()
      unsubscribe?.()
    }
  }, [commitSnapshot, enabled, key, readOnce, runtimeTarget, target])

  const refresh = useCallback(async () => {
    const generation = targetGenerationRef.current
    if (!targetRef.current || unsupportedRef.current) {
      return
    }
    const refreshId = ++refreshRequestIdRef.current
    await runWithPendingFlag(
      setIsLoading,
      () => readOnce(true, generation),
      () => targetGenerationRef.current === generation && refreshRequestIdRef.current === refreshId
    )
  }, [readOnce])

  const loadOlderMessages = useCallback(
    async (fromSeq?: number) => {
      const generation = targetGenerationRef.current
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
      await runWithPendingFlag(
        setIsLoadingMoreMessages,
        () =>
          loadEarlierSwarmMessagesPages({
            runtimeTarget: runtimeTargetRef.current,
            target: activeTarget,
            fromSeq,
            isCurrent: () => targetGenerationRef.current === generation,
            getSnapshot: () => snapshotRef.current,
            commitSnapshot,
            onStale: () => readOnce(true, generation)
          }),
        () => targetGenerationRef.current === generation
      )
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
