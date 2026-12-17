import { useEffect, useRef } from 'react'
import type { AgentSessionOptionsResult } from '../../../../../../src/shared/agent-session/options/protocol/agent-session-options-result'
import { BoundedMap } from '../../../../../../src/shared/collections/bounded-map'
import { readViewBase } from '../../../../query/host-read-client'
import { hostConnectionEpoch } from '../../../../query/host-status-query'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { callAgentSession } from '../../agent-session/mobile-structured-agent-session-rpc'

type Flight = { epoch: string; lease: string; promise: Promise<AgentSessionOptionsResult> }
const flights = new WeakMap<object, BoundedMap<string, Flight>>()

/** Coalesce concurrent in-flight agentSession.options reads for the same (connection, session, lease) without caching settled replies. */
export function readInFlightSessionOptions(
  client: RpcClient,
  sessionId: string,
  lease: string
): Promise<AgentSessionOptionsResult> {
  const base = readViewBase(client)
  const epoch = hostConnectionEpoch(client)
  let bySession = flights.get(base)
  if (!bySession) {
    flights.set(base, (bySession = new BoundedMap({ maxEntries: 32 })))
  }
  const existing = bySession.get(sessionId)
  if (existing && existing.epoch === epoch && existing.lease === lease) {
    return existing.promise
  }
  const promise = callAgentSession<AgentSessionOptionsResult>(client, 'agentSession.options', {
    sessionId
  })
  const flight: Flight = { epoch, lease, promise }
  bySession.set(sessionId, flight)
  const clear = () => {
    if (bySession?.get(sessionId) === flight) {
      bySession.delete(sessionId)
    }
  }
  void promise.then(clear, clear)
  return promise
}

export function clearInFlightSessionOptions(
  client: RpcClient | null,
  sessionId: string | null
): void {
  if (client && sessionId) {
    flights.get(readViewBase(client))?.delete(sessionId)
  }
}

export function useRereadOnOptionStampChange(
  chatKey: string,
  newLaunch: boolean,
  optionStamp: string | undefined,
  turnId: string | null | undefined,
  contextRefresh: number,
  reread: () => void
): void {
  const seen = useRef({ chatKey, optionStamp, lastDefined: optionStamp, turnId, contextRefresh })
  useEffect(() => {
    const prev = seen.current
    const lastDefined = optionStamp ?? (prev.chatKey === chatKey ? prev.lastDefined : undefined)
    seen.current = { chatKey, optionStamp, lastDefined, turnId, contextRefresh }
    // Existing chats treat the first status feed arrival as a baseline; drops/returns with a new stamp still reread.
    if (
      prev.chatKey === chatKey &&
      (((newLaunch || prev.lastDefined !== undefined) && prev.optionStamp !== optionStamp) ||
        prev.turnId !== turnId ||
        prev.contextRefresh !== contextRefresh)
    ) {
      reread()
    }
  }, [chatKey, newLaunch, optionStamp, turnId, contextRefresh, reread])
}
