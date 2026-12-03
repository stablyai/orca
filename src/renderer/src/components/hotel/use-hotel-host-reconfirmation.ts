// Whenever contact with a paired host begins again, ask the host itself about each terminal resident
// whose evidence predates that contact (see model/hotel-host-return.ts): one inventory read per host,
// then the host's own agent status for each listed pane and, where it recognises no agent, whether the
// pane's shell is provably alone and idle.
import { useEffect, useMemo, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { hostScopeCensusIsComplete } from '../../../../shared/execution-host/runtime-listing-host-scope'
import { toHostSessionPaneKey } from '../../../../shared/workspace-layout/terminal-surface-id'
import type {
  RuntimeTerminalAgentStatus,
  RuntimeTerminalListResultWithoutPreview
} from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { HostProcessInspection } from '../../../../shared/terminal/pty/lifecycle/terminal-process-inspection'
import type { HotelSourceSession } from './model/hotel-residents'
import {
  applyHotelHostVerdicts,
  hotelReconfirmDue,
  hotelReconfirmKey,
  noteHotelHostContacts,
  type HotelHostContact,
  type HotelHostVerdict
} from './model/hotel-host-return'

const RETRY_MS = 2_000
const CALL = { timeoutMs: 10_000, background: true } as const

// Shared by every Hotel in this window for its life, so new contact while no Hotel is showing is
// still noticed when one next shows, and an answer is not asked for twice.
let knownContacts: ReadonlyMap<string, HotelHostContact> = new Map()
const knownVerdicts = new Map<string, HotelHostVerdict>()

/** The state the host vouches for in an agent's pane, or null when it names none. */
function vouchedState(
  status: RuntimeTerminalAgentStatus['status']
): 'working' | 'needs-you' | 'idle' | null {
  return status === 'permission' ? 'needs-you' : status
}

type HostCall = { timeoutMs: number; background: true; signal: AbortSignal }

/** What the host vouches for in one listed, live pane. */
async function askPane(
  target: { kind: 'environment'; environmentId: string },
  handle: string,
  call: HostCall
): Promise<HotelHostVerdict> {
  const { agentStatus } = await callRuntimeRpc<{ agentStatus: RuntimeTerminalAgentStatus }>(
    target,
    'terminal.agentStatus',
    { terminal: handle },
    call
  )
  const state = agentStatus.isRunningAgent ? vouchedState(agentStatus.status) : null
  if (state) {
    return { kind: 'running', state, at: Date.now() }
  }
  if (agentStatus.isRunningAgent) {
    // An agent, but no current state the host can vouch for: an old claim is not confirmed.
    return { kind: 'unconfirmed', at: Date.now() }
  }
  // A restarted host has lost what the pane's output told it, and may not recognise every agent by
  // its process: no agent running is proof of departure only with the shell idle in front.
  const { process } = await callRuntimeRpc<{ process: HostProcessInspection }>(
    target,
    'terminal.inspectProcess',
    { terminal: handle },
    call
  )
  return { kind: process.idleShellProven === true ? 'ended' : 'unconfirmed', at: Date.now() }
}

/** The host's answer for each pane it could answer for, and whether any pane went unanswered; null
 *  when its inventory cannot settle the question (only a complete census can show a pane is gone).
 *  Once `signal` aborts (the Hotel closed, or the question changed) no further call is sent. */
async function askHost(
  environmentId: string,
  paneKeys: readonly string[],
  signal: AbortSignal
): Promise<{ verdicts: Map<string, HotelHostVerdict>; unanswered: boolean } | null> {
  const target = { kind: 'environment', environmentId } as const
  const call = { ...CALL, signal }
  const listed = await callRuntimeRpc<RuntimeTerminalListResultWithoutPreview>(
    target,
    'terminal.list',
    { limit: 10_000, includePreview: false, includeVisualLayouts: false },
    call
  )
  if (listed.truncated || !hostScopeCensusIsComplete(listed.hostScope)) {
    return null
  }
  const verdicts = new Map<string, HotelHostVerdict>()
  let unanswered = false
  for (const paneKey of paneKeys) {
    const hostPaneKey = toHostSessionPaneKey(paneKey)
    const terminal = listed.terminals.find(
      (entry) => `${entry.tabId}:${entry.leafId}` === hostPaneKey
    )
    if (!terminal || !terminal.connected || terminal.ptyId === null || terminal.exitCause) {
      verdicts.set(paneKey, { kind: 'ended', at: Date.now() })
      continue
    }
    try {
      verdicts.set(paneKey, await askPane(target, terminal.handle, call))
    } catch (error) {
      if (signal.aborted) {
        throw error
      }
      // One pane's failed question settles nothing about it, and nothing about the others.
      unanswered = true
    }
  }
  return { verdicts, unanswered }
}

/**
 * Sources as their paired hosts have confirmed them since contact with each host began again.
 * `contactIds` holds the contact id (hotelHostContactId) of each answering paired host; `now` is the
 * Hotel's freshness clock. Hosts are asked only while `active` (the Hotel is showing in a visible
 * window); contact is still noted meanwhile, so what is pending is asked once it shows again.
 */
export function useHotelHostReconfirmation(
  sources: readonly HotelSourceSession[],
  contactIds: ReadonlyMap<string, string>,
  now: number,
  active: boolean
): HotelSourceSession[] {
  const [contacts, setContacts] = useState(knownContacts)
  const [verdicts, setVerdicts] = useState<ReadonlyMap<string, HotelHostVerdict>>(
    () => new Map(knownVerdicts)
  )
  useEffect(() => {
    knownContacts = noteHotelHostContacts(knownContacts, contactIds, Date.now())
    setContacts(knownContacts)
  }, [contactIds])

  // `${hostId}|${paneKey}|${since}` for each resident the host must be asked about now.
  const pendingKey = useMemo(
    () =>
      sources
        .flatMap((source) => {
          const key = hotelReconfirmKey(source, contacts)
          return key !== null && hotelReconfirmDue(source, verdicts.get(key), now) ? [key] : []
        })
        .sort()
        .join('\n'),
    [sources, contacts, verdicts, now]
  )

  // A host whose inventory could not settle the question is asked again after a pause.
  const [attempt, setAttempt] = useState(0)
  const [unsettled, setUnsettled] = useState(false)
  useEffect(() => {
    if (!pendingKey || !active) {
      return
    }
    const stop = new AbortController()
    const byHost = new Map<string, string[]>()
    for (const key of pendingKey.split('\n')) {
      const hostId = key.split('|')[0] ?? ''
      byHost.set(hostId, [...(byHost.get(hostId) ?? []), key])
    }
    const ask = async (): Promise<boolean> => {
      let missed = false
      for (const [hostId, keys] of byHost) {
        const parsed = parseExecutionHostId(hostId)
        if (parsed?.kind !== 'runtime') {
          continue
        }
        const paneOf = (key: string): string => key.split('|')[1] ?? ''
        const answers = await askHost(parsed.environmentId, keys.map(paneOf), stop.signal).catch(
          () => null
        )
        if (stop.signal.aborted) {
          return false
        }
        if (!answers) {
          missed = true
          continue
        }
        missed = missed || answers.unanswered
        for (const key of keys) {
          const verdict = answers.verdicts.get(paneOf(key))
          if (verdict) {
            knownVerdicts.set(key, verdict)
          }
        }
        setVerdicts(new Map(knownVerdicts))
      }
      return missed
    }
    void ask().then((missed) => {
      if (!stop.signal.aborted) {
        setUnsettled(missed)
      }
    })
    return () => stop.abort()
  }, [pendingKey, attempt, active])
  useEffect(() => {
    if (!unsettled || !active) {
      return
    }
    const retry = setTimeout(() => {
      setUnsettled(false)
      setAttempt((count) => count + 1)
    }, RETRY_MS)
    return () => clearTimeout(retry)
  }, [unsettled, active])

  return useMemo(
    () => applyHotelHostVerdicts(sources, contacts, verdicts, now),
    [sources, contacts, verdicts, now]
  )
}
