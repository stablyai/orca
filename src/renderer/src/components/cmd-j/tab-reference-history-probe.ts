import {
  AI_VAULT_AGENTS,
  isAiVaultSessionResumableContent,
  type AiVaultSession
} from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { AI_VAULT_TITLE_FIT } from '../../../../shared/ai-vault/search/ai-vault-search-title-match'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callStructuredSessionParty } from '@/lib/agent-session/open/structured-session-restore'
import { readCachedAiVaultSessionList } from '@/components/right-sidebar/ai-vault/scanning/ai-vault-session-list-request'
import {
  aiVaultSearchHitToSession,
  canResumeAiVaultSearchHit
} from '@/components/right-sidebar/ai-vault/search/ai-vault-search-session'

const AI_VAULT_PALETTE_SCAN_LIMIT = 200

export type ProbedStructuredHit = {
  kind: 'structured'
  sessionId: string
  workspaceId: string
  executionHostId: ExecutionHostId
  target: RuntimeClientTarget
}

export type HistoryProbeState = {
  queryKey: string
  sessions: AiVaultSession[]
  probedStructured: ProbedStructuredHit | null
  probedCli: AiVaultSession | null
  settled: boolean
}

export function sessionMatchesId(session: AiVaultSession, targetId: string): boolean {
  const lower = targetId.toLowerCase()
  return (
    session.sessionId.toLowerCase() === lower ||
    session.structuredSession?.sessionId.toLowerCase() === lower
  )
}

/**
 * Progressive per-host history lookup for a target session ID.
 * Never uses `executionHostScope: 'all'` so slow remote hosts cannot block local hits.
 */
export function startTabReferenceHistoryProbe(args: {
  queryKey: string
  targetSessionId: string
  connectedRuntimeEnvIds: readonly string[]
  setProbeState: React.Dispatch<React.SetStateAction<HistoryProbeState>>
}): () => void {
  const { queryKey, targetSessionId, connectedRuntimeEnvIds, setProbeState } = args
  const controller = new AbortController()
  const requestTokens: string[] = []
  let active = true

  const hostScopes: ExecutionHostId[] = [
    LOCAL_EXECUTION_HOST_ID,
    ...connectedRuntimeEnvIds.map((id) => toRuntimeExecutionHostId(id))
  ]

  const mergeSessions = (incoming: readonly AiVaultSession[]) => {
    if (!active || controller.signal.aborted) {
      return
    }
    const matched = incoming.filter(
      (session) =>
        isAiVaultSessionResumableContent(session) && sessionMatchesId(session, targetSessionId)
    )
    if (matched.length === 0) {
      return
    }
    setProbeState((prev) => {
      const base = prev.queryKey === queryKey ? prev.sessions : []
      const seen = new Set(base.map((s) => `${s.executionHostId}:${s.agent}:${s.sessionId}`))
      const next = [...base]
      for (const session of matched) {
        const key = `${session.executionHostId}:${session.agent}:${session.sessionId}`
        if (!seen.has(key)) {
          seen.add(key)
          next.push(session)
        }
      }
      return {
        queryKey,
        sessions: next,
        probedStructured: prev.queryKey === queryKey ? prev.probedStructured : null,
        probedCli: prev.queryKey === queryKey ? prev.probedCli : null,
        settled: prev.queryKey === queryKey ? prev.settled : false
      }
    })
  }

  // 1. Synchronous cache hits first across local and connected runtime hosts.
  const initialHits: AiVaultSession[] = []
  for (const hostScope of hostScopes) {
    const cached = readCachedAiVaultSessionList({
      executionHostScope: hostScope,
      scopePaths: [],
      sessionLimit: AI_VAULT_PALETTE_SCAN_LIMIT
    })
    if (cached) {
      for (const session of cached.sessions) {
        if (
          isAiVaultSessionResumableContent(session) &&
          sessionMatchesId(session, targetSessionId)
        ) {
          initialHits.push(session)
        }
      }
    }
  }

  setProbeState({
    queryKey,
    sessions: initialHits,
    probedStructured: null,
    probedCli: null,
    settled: false
  })

  // 2. Per-host progressive AI Vault list scan.
  const listPromises = hostScopes.map(async (hostScope) => {
    const requestToken = createNonSecureContextUuid()
    requestTokens.push(requestToken)
    try {
      const result = await window.api.aiVault.listSessions({
        executionHostScope: hostScope,
        scopePaths: [],
        limit: AI_VAULT_PALETTE_SCAN_LIMIT,
        background: true,
        includeAntigravityIdeSessions: true,
        requestToken
      })
      mergeSessions(result.sessions)
    } catch {
      // Best-effort per host; unreachable or cancelled hosts do not block others.
    }
  })

  // 3. Read-only `orchestration.partyLocation` probe across local + connected paired servers.
  const hostTargets: { target: RuntimeClientTarget; executionHostId: ExecutionHostId }[] = [
    { target: { kind: 'local' }, executionHostId: LOCAL_EXECUTION_HOST_ID },
    ...connectedRuntimeEnvIds.map((id) => ({
      target: { kind: 'environment' as const, environmentId: id },
      executionHostId: toRuntimeExecutionHostId(id)
    }))
  ]
  const partyProbePromises = hostTargets.map(async ({ target, executionHostId }) => {
    try {
      const res = await callStructuredSessionParty(
        target,
        'orchestration.partyLocation',
        `orca_session_id:${targetSessionId}`,
        [],
        { admissionSignal: controller.signal }
      )
      if (!active || controller.signal.aborted) {
        return
      }
      if (res?.location?.kind === 'chat') {
        const hit: ProbedStructuredHit = {
          kind: 'structured',
          sessionId: res.location.sessionId,
          workspaceId: res.location.worktreeId,
          executionHostId,
          target
        }
        setProbeState((prev) =>
          prev.queryKey === queryKey && !prev.probedStructured
            ? { ...prev, probedStructured: hit }
            : prev
        )
      }
    } catch {
      // Read-only probe failure is non-fatal.
    }
  })

  // 4. Indexed exact namedSessions probe for older CLI sessions beyond the 200-item scan window.
  const indexedSearchPromises = hostScopes.map(async (hostScope) => {
    if (targetSessionId.length > 512) {
      return
    }
    try {
      const res = await window.api.aiVault.searchSessions(
        {
          query: targetSessionId,
          namedSessions: AI_VAULT_AGENTS.map((agent) => ({
            agent,
            sessionId: targetSessionId,
            fit: AI_VAULT_TITLE_FIT.whole
          })),
          titles: false,
          freshness: 'indexed',
          limit: 4
        },
        hostScope
      )
      if (!active || controller.signal.aborted || res?.kind !== 'results') {
        return
      }
      const hit = res.hits.find(
        (candidate) =>
          candidate.sessionId.toLowerCase() === queryKey && canResumeAiVaultSearchHit(candidate)
      )
      if (!hit) {
        return
      }
      const session = aiVaultSearchHitToSession(hit, hostScope)
      if (isAiVaultSessionResumableContent(session)) {
        setProbeState((prev) =>
          prev.queryKey === queryKey && !prev.probedCli ? { ...prev, probedCli: session } : prev
        )
      }
    } catch {
      // Unindexed hosts or cancelled probes are ignored.
    }
  })

  void Promise.allSettled([...listPromises, ...partyProbePromises, ...indexedSearchPromises]).then(
    () => {
      if (active && !controller.signal.aborted) {
        setProbeState((prev) => (prev.queryKey === queryKey ? { ...prev, settled: true } : prev))
      }
    }
  )

  return () => {
    active = false
    controller.abort()
    for (const requestToken of requestTokens) {
      void window.api.aiVault.cancelListSessions({ requestToken }).catch(() => {})
    }
  }
}
