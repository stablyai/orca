import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AntigravitySwarmMemberTranscriptResult,
  SwarmSnapshot,
  SwarmTarget
} from '../../../../../shared/antigravity-swarm/antigravity-swarm-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { createSwarmBoardOwnership, startSwarmBoardSubscription } from './swarm-board-subscription'
import {
  clearSwarmFrameCache,
  createSwarmFrameCache,
  fetchSwarmFrameDataUrl
} from './swarm-frame-loader'
import {
  applySwarmReadError,
  applySwarmReadOutcome,
  loadEarlierSwarmMessagesPages,
  readSwarmMemberTranscriptRpc,
  readSwarmRpc,
  runWithPendingFlag,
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
  const ownershipRef = useRef(createSwarmBoardOwnership())

  useEffect(() => {
    targetRef.current = target
    runtimeTargetRef.current = runtimeTarget
  }, [runtimeTarget, target])

  const commitSnapshot = useCallback((next: SwarmSnapshot | null) => {
    snapshotRef.current = next
    setSnapshot(next)
  }, [])

  const readOnce = useCallback(
    async (forceFull: boolean, expectedGeneration?: number, coalesce = false) => {
      const own = ownershipRef.current
      const generation = expectedGeneration ?? own.gen
      const activeTarget = targetRef.current
      if (
        !activeTarget ||
        unsupportedRef.current ||
        own.gen !== generation ||
        (coalesce && own.inFlightGen === generation)
      ) {
        return
      }
      const requestId = ++own.readId
      const startObs = own.obs
      own.inFlightGen = generation
      const ownsState = (): boolean =>
        own.gen === generation && own.readId === requestId && own.obs === startObs
      try {
        const result = await readSwarmRpc(
          runtimeTargetRef.current,
          activeTarget,
          snapshotRef.current,
          forceFull
        )
        if (own.readId === requestId) {
          own.inFlightGen = null
        }
        if (!ownsState()) {
          return
        }
        own.obs += 1
        applySwarmReadOutcome(result, snapshotRef.current, commitSnapshot, setError)
      } catch (err) {
        if (own.readId === requestId) {
          own.inFlightGen = null
        }
        if (!ownsState()) {
          return
        }
        own.obs += 1
        applySwarmReadError(
          err,
          () => {
            unsupportedRef.current = true
          },
          commitSnapshot,
          setError
        )
      }
    },
    [commitSnapshot]
  )

  useEffect(() => {
    const own = ownershipRef.current
    const generation = ++own.gen
    own.obs += 1
    own.readId += 1
    own.inFlightGen = null
    unsupportedRef.current = false
    clearSwarmFrameCache(frameCacheRef.current)
    commitSnapshot(null)
    setError(null)
    setIsLoadingMoreMessages(false)
    if (!enabled || !target) {
      setIsLoading(false)
      return () => {
        own.gen += 1
        own.inFlightGen = null
      }
    }
    return startSwarmBoardSubscription({
      runtimeTarget,
      target,
      generation,
      ownership: own,
      isUnsupported: () => unsupportedRef.current,
      markUnsupported: () => {
        unsupportedRef.current = true
      },
      getSnapshot: () => snapshotRef.current,
      commitSnapshot,
      setError,
      setIsLoading,
      readOnce
    })
  }, [commitSnapshot, enabled, key, readOnce, runtimeTarget, target])

  const refresh = useCallback(async () => {
    const own = ownershipRef.current
    const generation = own.gen
    if (!targetRef.current || unsupportedRef.current) {
      return
    }
    const refreshId = ++own.refreshId
    await runWithPendingFlag(
      setIsLoading,
      () => readOnce(true, generation),
      () => own.gen === generation && own.refreshId === refreshId
    )
  }, [readOnce])

  const loadOlderMessages = useCallback(
    async (fromSeq?: number) => {
      const own = ownershipRef.current
      const generation = own.gen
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
            isCurrent: () => own.gen === generation,
            getSnapshot: () => snapshotRef.current,
            commitSnapshot,
            onStale: () => readOnce(true, generation)
          }),
        () => own.gen === generation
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
