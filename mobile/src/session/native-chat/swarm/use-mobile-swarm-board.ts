import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AntigravitySwarmMemberTranscriptResult,
  SwarmSnapshot,
  SwarmTarget
} from '../../../../../src/shared/antigravity-swarm/antigravity-swarm-types'
import { recomputeOn } from '../../../hooks/recompute-on'
import { useRpcClientContext } from '../../../transport/connection/client-context'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  applyMobileSwarmDelta,
  prependMobileEarlierMessages,
  type UseSwarmBoardStateOptions,
  type UseSwarmBoardStateResult
} from './mobile-swarm-board-model'
import { fetchMobileSwarmFrameDataUrl } from './mobile-swarm-frame-loader'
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

async function withPendingFlag(
  setPending: (value: boolean) => void,
  task: () => Promise<void>
): Promise<void> {
  setPending(true)
  try {
    await task()
  } catch {
    // Callers handle and record domain errors inside task.
  } finally {
    setPending(false)
  }
}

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
  const frameCacheRef = useRef<Map<string, string>>(new Map())
  const targetRef = useRef<SwarmTarget | null>(target)
  const clientRef = useRef<RpcClient | null>(client)

  useEffect(() => {
    targetRef.current = target
    clientRef.current = client
  }, [client, target])

  const commitSnapshot = useCallback((next: SwarmSnapshot | null) => {
    snapshotRef.current = next
    setSnapshot(next)
  }, [])

  const readOnce = useCallback(
    async (forceFull: boolean) => {
      const activeClient = clientRef.current
      const activeTarget = targetRef.current
      if (!activeClient || !activeTarget || unsupportedRef.current) {
        return
      }
      const outcome = await readMobileSwarmRpc(
        activeClient,
        activeTarget,
        snapshotRef.current,
        forceFull
      )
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
      const { result } = outcome
      if (!result.ok) {
        if (result.error === 'session_not_found' || result.error === 'unsupported_location') {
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
        const latest = snapshotRef.current
        if (latest && latest.rosterKey === result.delta.rosterKey) {
          commitSnapshot(applyMobileSwarmDelta(latest, result.delta))
        }
      }
    },
    [commitSnapshot]
  )

  const key = targetKeyOf(target)
  useEffect(() => {
    unsupportedRef.current = false
    frameCacheRef.current.clear()
    commitSnapshot(null)
    setError(null)
    if (!enabled || !target || !client) {
      setIsLoading(false)
      return undefined
    }
    let cancelled = false
    let pollTimer: ReturnType<typeof setInterval> | null = null
    setIsLoading(true)

    const startPoll = (): void => {
      if (cancelled || unsupportedRef.current || pollTimer !== null) {
        return
      }
      pollTimer = setInterval(() => {
        if (!cancelled && !unsupportedRef.current) {
          void readOnce(false)
        }
      }, FALLBACK_POLL_MS)
    }

    const unsubscribe = subscribeMobileSwarmStream(
      client,
      target,
      (raw) => {
        if (cancelled) {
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
          const latest = snapshotRef.current
          if (latest && latest.rosterKey === raw.rosterKey) {
            commitSnapshot(applyMobileSwarmDelta(latest, raw.delta))
          } else {
            void readOnce(true)
          }
          setError(null)
        } else if (raw.type === 'error') {
          if (raw.reason === 'session_not_found' || raw.reason === 'unsupported_location') {
            commitSnapshot(null)
            setError(null)
          } else {
            setError(raw.reason)
          }
        }
      },
      startPoll
    )

    void readOnce(true).finally(() => {
      if (!cancelled) {
        setIsLoading(false)
      }
    })

    return () => {
      cancelled = true
      if (pollTimer !== null) {
        clearInterval(pollTimer)
      }
      unsubscribe()
    }
  }, [client, commitSnapshot, enabled, key, readOnce, target])

  const refresh = useCallback(async () => {
    await withPendingFlag(setIsLoading, () => readOnce(true))
  }, [readOnce])

  const loadOlderMessages = useCallback(
    async (fromSeq?: number) => {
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
      await withPendingFlag(setIsLoadingMoreMessages, async () => {
        const result = await readMobileEarlierMessagesRpc(
          activeClient,
          activeTarget,
          current,
          fromSeq
        )
        if (result?.ok) {
          if (result.stale) {
            await readOnce(true)
            return
          }
          const latest = snapshotRef.current
          if (latest && latest.rosterKey === result.rosterKey) {
            commitSnapshot(prependMobileEarlierMessages(latest, result))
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
    return fetchMobileSwarmFrameDataUrl(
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
