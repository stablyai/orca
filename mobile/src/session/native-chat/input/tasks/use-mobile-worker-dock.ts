import { useEffect, useState } from 'react'
import {
  bindDeferredRpcOperation,
  defineRpcOperation
} from '../../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../../transport/rpc/rpc-operation-result-reader'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../../../transport/connection/connection-state'
import type { WorkerDockPresence } from '#shared/agent-session/background-tasks/agent-session-background-task-wire'
import { WorkerDockSnapshot, type WorkerDockEntry } from '#shared/orchestration/dock/worker-dock'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'

const NONE: readonly WorkerDockEntry[] = []

const probeRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.worker-dock-probe',
    method: 'orchestration.workerDockRead',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('worker-dock-probe', WorkerDockSnapshot)
  })
)

// A refusal is an older host's answer; anything else (a relayed server's socket reset) is retried.
const REFUSALS = new Set(['forbidden', 'method_not_found', 'unsupported_method'])
const RETRY_MS = 5_000

/** A coordinator chat's current workers (live ones and recent failures), from the host that runs
 *  them. The host's background-task presence can lag a paired server's workers, so a missing
 *  presence is probed and a closed one still opens the stream, as the desktop feed does. */
export function useMobileWorkerDock({
  client,
  connState,
  sessionId,
  presence
}: {
  client: RpcClient | null
  connState: ConnectionState
  sessionId: string | null
  presence: WorkerDockPresence | undefined
}): readonly WorkerDockEntry[] {
  const party = sessionId && isOrcaSessionId(sessionId) ? formatOrcaSessionAddress(sessionId) : null
  const connected = connState === 'connected'
  const [rows, setRows] = useState<{ party: string; list: readonly WorkerDockEntry[] } | null>(null)
  // Bumped to reopen a stream that ended other than by refusal.
  const [attempt, setAttempt] = useState(0)
  // A chat with work found by a probe, even when the host's presence feed hasn't announced it.
  const [probedParty, setProbedParty] = useState<string | null>(null)

  // A chat the host hasn't indexed since it started has no presence until one read seeds it. The
  // seed answer can be empty for a source indexed before its paired workers arrived, so read the
  // current roster instead and use it if it has rows; the stream keeps it current afterwards.
  const hasPresence = presence !== undefined
  useEffect(() => {
    if (!client || !connected || !party || hasPresence) {
      return
    }
    let current = true
    void probeRead
      .request(client, { party, includeRows: true, currentOnly: true })
      .then((response) => {
        if (!current) {
          return
        }
        const verdict = probeRead.interpret(response)
        if (!verdict.accepted || !verdict.value) {
          return
        }
        const snapshot = verdict.value
        const list = snapshot.unavailable ? NONE : currentRows(snapshot)
        if (list.length > 0) {
          setProbedParty(party)
          setRows({ party, list })
        }
      })
      .catch(() => {})
    return () => {
      current = false
    }
  }, [client, connected, hasPresence, party])

  const open = hasPresence || probedParty === party
  useEffect(() => {
    if (!client || !connected || !party || !open) {
      setRows(null)
      return
    }
    let revision = -1
    let retry: ReturnType<typeof setTimeout> | undefined
    const stop = client.subscribe(
      'orchestration.workerDockSubscribe',
      { party, includeRows: true, currentOnly: true },
      (raw) => {
        const parsed = WorkerDockSnapshot.safeParse(raw)
        if (parsed.success) {
          const snapshot = parsed.data
          if (snapshot.revision >= revision) {
            revision = snapshot.revision
            setRows({ party, list: snapshot.unavailable ? NONE : currentRows(snapshot) })
          }
          return
        }
        if (typeof raw !== 'object' || raw === null || !('type' in raw)) {
          // A snapshot this build can't read (a newer host's state): show none rather than stale rows.
          setRows(null)
          return
        }
        if (raw.type !== 'end' && raw.type !== 'error') {
          return
        }
        const error = 'error' in raw && typeof raw.error === 'object' ? raw.error : null
        const code = error && 'code' in error ? String(error.code) : ''
        setRows(null)
        if (retry === undefined && !REFUSALS.has(code)) {
          retry = setTimeout(() => setAttempt((n) => n + 1), RETRY_MS)
        }
      }
    )
    return () => {
      clearTimeout(retry)
      stop()
    }
  }, [attempt, client, connected, party, open])

  return rows?.party === party ? rows.list : NONE
}

/** Each listed worker with its identity's lifecycle, which a cached detail can lag. */
function currentRows(snapshot: WorkerDockSnapshot): readonly WorkerDockEntry[] {
  const details = new Map(snapshot.rows.map((row) => [row.id, row]))
  const list = snapshot.identities.flatMap((identity) => {
    const row = details.get(identity.id)
    return row
      ? [
          {
            ...row,
            state: identity.state,
            changedAt: identity.changedAt,
            settlement: identity.settlement
          }
        ]
      : []
  })
  return list.length ? list : NONE
}
