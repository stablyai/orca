import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AntigravitySwarmMemberTranscriptResult,
  SwarmSnapshot,
  SwarmTarget
} from '../../../../../src/shared/antigravity-swarm/antigravity-swarm-types'
import { recomputeOn } from '../../../hooks/recompute-on'
import { useRpcClientContext } from '../../../transport/connection/client-context'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type {
  UseSwarmBoardStateOptions,
  UseSwarmBoardStateResult
} from './mobile-swarm-board-model'
import {
  applyMobileSwarmReadResult,
  applyMobileSwarmStreamEvent,
  loadMobileEarlierMessagesPages,
  runMobilePendingFlag
} from './mobile-swarm-board-transitions'
import * as mobileSwarmFrameLoader from './mobile-swarm-frame-loader'
import {
  MOBILE_SWARM_UNAVAILABLE_ERROR,
  readMobileEarlierMessagesRpc,
  readMobileMemberTranscriptRpc,
  readMobileSwarmRpc,
  subscribeMobileSwarmStream
} from './mobile-swarm-rpc-operations'

export type { UseSwarmBoardStateOptions, UseSwarmBoardStateResult }

export type UseMobileSwarmBoardOptions = UseSwarmBoardStateOptions & {
  client?: RpcClient | null
  hostId?: string | null
}

const FALLBACK_POLL_MS = 3_000

function targetKeyOf(target: SwarmTarget | null): string {
  if (!target) {
    return 'none'
  }
  return target.kind === 'session'
    ? `session:${target.sessionId}`
    : `terminal:${target.paneKey}:${target.conversationId ?? ''}`
}

function resolveActiveClient(
  explicitClient: RpcClient | null | undefined,
  hostId: string | null | undefined,
  allClients: readonly { hostId: string; client: RpcClient }[]
): RpcClient | null {
  if (explicitClient !== undefined) {
    return explicitClient
  }
  if (hostId) {
    const matched = allClients.find((entry) => entry.hostId === hostId)
    if (matched) {
      return matched.client
    }
  }
  const connected = allClients.find((entry) => entry.client.getState() === 'connected')
  return connected?.client ?? allClients[0]?.client ?? null
}

export function useMobileSwarmBoard(options: UseMobileSwarmBoardOptions): UseSwarmBoardStateResult {
  const { target, enabled = true, hostId } = options
  const connections = useRpcClientContext()
  const [hostTick, setHostTick] = useState(0)

  useEffect(() => {
    if (options.client !== undefined) {
      return undefined
    }
    return connections.subscribeAllHosts(() => setHostTick((v) => v + 1))
  }, [connections, options.client])

  const client = useMemo(
    () =>
      recomputeOn([hostTick], () =>
        resolveActiveClient(options.client, hostId, connections.getAllClients())
      ),
    [connections, hostId, hostTick, options.client]
  )

  const [snapshot, setSnapshot] = useState<SwarmSnapshot | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [isLoadingMoreMessages, setIsLoadingMoreMessages] = useState(false)

  const snapshotRef = useRef<SwarmSnapshot | null>(null)
  const unsupportedRef = useRef(false)
  const frameCacheRef = useRef(mobileSwarmFrameLoader.createMobileSwarmFrameCache())
  const targetRef = useRef<SwarmTarget | null>(target)
  const clientRef = useRef<RpcClient | null>(client)
  const targetGenerationRef = useRef(0)
  const observationSeqRef = useRef(0)
  const readRequestIdRef = useRef(0)
  const readInFlightGenRef = useRef<number | null>(null)
  const refreshRequestIdRef = useRef(0)

  useEffect(() => {
    targetRef.current = target
    clientRef.current = client
  }, [client, target])

  const commitSnapshot = useCallback((next: SwarmSnapshot | null) => {
    snapshotRef.current = next
    setSnapshot(next)
  }, [])

  const readOnce = useCallback(
    async (forceFull: boolean, expectedGeneration?: number, coalesce = false) => {
      const generation = expectedGeneration ?? targetGenerationRef.current
      const activeClient = clientRef.current
      const activeTarget = targetRef.current
      if (
        !activeClient ||
        !activeTarget ||
        unsupportedRef.current ||
        targetGenerationRef.current !== generation
      ) {
        return
      }
      if (coalesce && readInFlightGenRef.current === generation) {
        return
      }
      const requestId = ++readRequestIdRef.current
      const startObservation = observationSeqRef.current
      readInFlightGenRef.current = generation
      const outcome = await readMobileSwarmRpc(
        activeClient,
        activeTarget,
        snapshotRef.current,
        forceFull
      )
      if (readRequestIdRef.current === requestId) {
        readInFlightGenRef.current = null
      }
      if (
        targetGenerationRef.current !== generation ||
        readRequestIdRef.current !== requestId ||
        observationSeqRef.current !== startObservation
      ) {
        return
      }
      observationSeqRef.current += 1
      if (outcome.kind === 'unsupported') {
        unsupportedRef.current = true
        commitSnapshot(null)
        setError(null)
        return
      }
      if (outcome.kind === 'error') {
        setError(outcome.reason)
        return
      }
      applyMobileSwarmReadResult(outcome.result, snapshotRef.current, commitSnapshot, setError)
    },
    [commitSnapshot]
  )

  const key = targetKeyOf(target)
  useEffect(() => {
    const generation = ++targetGenerationRef.current
    observationSeqRef.current += 1
    readRequestIdRef.current += 1
    readInFlightGenRef.current = null
    unsupportedRef.current = false
    mobileSwarmFrameLoader.clearMobileSwarmFrameCache(frameCacheRef.current)
    commitSnapshot(null)
    setError(null)
    setIsLoadingMoreMessages(false)
    if (!enabled || !target || !client) {
      setIsLoading(false)
      return () => {
        targetGenerationRef.current += 1
        readInFlightGenRef.current = null
      }
    }
    let cancelled = false
    let pollTimer: ReturnType<typeof setInterval> | null = null
    const isCurrent = (): boolean => !cancelled && targetGenerationRef.current === generation
    setIsLoading(true)

    const startPoll = (): void => {
      if (!isCurrent() || unsupportedRef.current || pollTimer !== null) {
        return
      }
      pollTimer = setInterval(() => {
        if (isCurrent() && !unsupportedRef.current) {
          void readOnce(false, generation, true)
        }
      }, FALLBACK_POLL_MS)
    }

    const unsubscribe = subscribeMobileSwarmStream(
      client,
      target,
      (raw) => {
        if (!isCurrent()) {
          return
        }
        observationSeqRef.current += 1
        setIsLoading(false)
        applyMobileSwarmStreamEvent(raw, snapshotRef.current, commitSnapshot, setError, () => {
          void readOnce(true, generation)
        })
        if (raw.type === 'error') {
          startPoll()
        }
      },
      startPoll
    )

    const initialLoadId = ++refreshRequestIdRef.current
    void readOnce(true, generation).finally(() => {
      if (isCurrent() && refreshRequestIdRef.current === initialLoadId) {
        setIsLoading(false)
      }
    })

    return () => {
      cancelled = true
      targetGenerationRef.current += 1
      readInFlightGenRef.current = null
      if (pollTimer !== null) {
        clearInterval(pollTimer)
      }
      unsubscribe()
    }
  }, [client, commitSnapshot, enabled, key, readOnce, target])

  const refresh = useCallback(async () => {
    const generation = targetGenerationRef.current
    if (!clientRef.current || !targetRef.current || unsupportedRef.current) {
      return
    }
    const refreshId = ++refreshRequestIdRef.current
    await runMobilePendingFlag(
      setIsLoading,
      () => readOnce(true, generation),
      () => targetGenerationRef.current === generation && refreshRequestIdRef.current === refreshId
    )
  }, [readOnce])

  const loadOlderMessages = useCallback(
    async (fromSeq?: number) => {
      const generation = targetGenerationRef.current
      const activeClient = clientRef.current
      const activeTarget = targetRef.current
      const current = snapshotRef.current
      if (
        !activeClient ||
        !activeTarget ||
        !current ||
        current.messagesOffset <= 0 ||
        current.messages.length === 0
      ) {
        return
      }
      await runMobilePendingFlag(
        setIsLoadingMoreMessages,
        () =>
          loadMobileEarlierMessagesPages({
            fromSeq,
            isCurrent: () => targetGenerationRef.current === generation,
            getSnapshot: () => snapshotRef.current,
            readPage: (cursor) =>
              readMobileEarlierMessagesRpc(activeClient, activeTarget, cursor, fromSeq),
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
      const activeClient = clientRef.current
      const activeTarget = targetRef.current
      if (!activeClient || !activeTarget || unsupportedRef.current) {
        return { ok: false, error: MOBILE_SWARM_UNAVAILABLE_ERROR }
      }
      return readMobileMemberTranscriptRpc(activeClient, activeTarget, memberName, beforeStep)
    },
    []
  )

  const loadFrameDataUrl = useCallback(async (framePath: string): Promise<string | null> => {
    const activeClient = clientRef.current
    const activeTarget = targetRef.current
    if (!activeClient || !activeTarget || unsupportedRef.current) {
      return null
    }
    return mobileSwarmFrameLoader.fetchMobileSwarmFrameDataUrl(
      frameCacheRef.current,
      activeClient,
      activeTarget,
      framePath
    )
  }, [])

  return {
    snapshot,
    hasSwarm: snapshot !== null,
    isLoading,
    error,
    hasMoreMessages: snapshot ? snapshot.messagesOffset > 0 : false,
    isLoadingMoreMessages,
    loadOlderMessages,
    refresh,
    loadMemberTranscript,
    loadFrameDataUrl
  }
}
