import { useEffect, useMemo, useState } from 'react'
import { History } from 'lucide-react'
import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { createRecognizedPaletteRank } from '../../../../shared/palette-match/palette-document'
import { parseTabReferenceQuery } from '../../../../shared/tab-reference/parsed-tab-reference'
import type { OtherWindowTabOverview } from '../../../../shared/window-ownership/window-ownership-contracts'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { runtimeHostConnectionState } from '../../../../shared/remote-runtime/host-status/runtime-host-connection-state'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { agentLabel } from '../../../../shared/ai-vault/session-display/ai-vault-session-filters'
import {
  collectAllOpenSessionIds,
  type TerminalSessionLookupState
} from '@/lib/workspace/search/tabs/open-session-identities'
import {
  restoreStructuredSessionFromPalette,
  resumeCliSessionFromPalette
} from '@/lib/workspace/search/tabs/tab-reference-history-restore'
import {
  TAB_REFERENCE_HISTORY_PALETTE_SOURCE_ID,
  type PaletteExtraResult,
  type PaletteExtraSource
} from './palette-extra-results'
import {
  startTabReferenceHistoryProbe,
  type HistoryProbeState
} from './tab-reference-history-probe'

function shortId(id: string): string {
  return id.length > 14 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id
}

function sessionUpdatedTimestamp(session: AiVaultSession): number | null {
  const parsed = Date.parse(session.updatedAt ?? session.modifiedAt)
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * Historical tab/session restore source for Cmd+J.
 * Only activates when the query parses as an explicit tab/session reference or bare UUID,
 * performing zero IPC during normal searches or while the palette is closed.
 */
export function useTabReferenceHistoryPaletteSource({
  query,
  visible,
  scoped,
  otherWindowOverview,
  unifiedTabsByWorktree,
  terminalLookup
}: {
  query: string
  visible: boolean
  scoped: boolean
  otherWindowOverview: readonly OtherWindowTabOverview[] | null
  unifiedTabsByWorktree: Readonly<Record<string, readonly Tab[]>>
  terminalLookup: TerminalSessionLookupState
}): PaletteExtraSource | null {
  const parsed = useMemo(
    () => (visible && !scoped ? parseTabReferenceQuery(query) : null),
    [query, scoped, visible]
  )
  const targetSessionId = parsed?.orcaSessionId ?? null
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const runtimeStatusByEnvironmentId = useRuntimeStatusByEnvironmentId()

  const connectedRuntimeEnvIds = useMemo(
    () =>
      runtimeEnvironments
        .filter((env) => {
          const entry = runtimeStatusByEnvironmentId.get(env.id)
          return (
            runtimeHostConnectionState({
              hasStatusEntry: Boolean(entry),
              status: entry?.status,
              remoteControl: entry?.remoteControl
            }) === 'connected'
          )
        })
        .map((env) => env.id),
    [runtimeEnvironments, runtimeStatusByEnvironmentId]
  )

  // Dedupe against reactive unfiltered store state + cross-window overview so newly opened sessions clear immediately.
  const openSessionIds = useMemo(() => {
    if (!visible || !targetSessionId) {
      return null
    }
    return collectAllOpenSessionIds({
      unifiedTabsByWorktree,
      lookup: terminalLookup,
      otherWindowOverview
    })
  }, [otherWindowOverview, targetSessionId, terminalLookup, unifiedTabsByWorktree, visible])

  const alreadyOpen = Boolean(targetSessionId && openSessionIds?.has(targetSessionId.toLowerCase()))
  const queryKey = visible && targetSessionId && !alreadyOpen ? targetSessionId.toLowerCase() : ''

  const [probeState, setProbeState] = useState<HistoryProbeState>({
    queryKey: '',
    sessions: [],
    probedStructured: null,
    probedCli: null,
    settled: false
  })

  useEffect(() => {
    if (!queryKey || !targetSessionId) {
      return
    }
    return startTabReferenceHistoryProbe({
      queryKey,
      targetSessionId,
      connectedRuntimeEnvIds,
      setProbeState
    })
  }, [connectedRuntimeEnvIds, queryKey, targetSessionId])

  return useMemo<PaletteExtraSource | null>(() => {
    if (!visible || !parsed || !targetSessionId || alreadyOpen || otherWindowOverview === null) {
      return null
    }

    const activeState = probeState.queryKey === queryKey ? probeState : null
    const results: PaletteExtraResult[] = []
    const emittedSessionIds = new Set<string>()
    const rank = createRecognizedPaletteRank()

    const pushAiVaultSession = (session: AiVaultSession, order: number) => {
      const canonicalId = (session.structuredSession?.sessionId ?? session.sessionId).toLowerCase()
      if (emittedSessionIds.has(canonicalId) || openSessionIds?.has(canonicalId)) {
        return
      }
      emittedSessionIds.add(canonicalId)
      const isChat = Boolean(session.structuredSession)
      const label = agentLabel(session.agent)
      results.push({
        id: `history-session:${session.executionHostId}:${session.agent}:${session.sessionId}`,
        title: session.title || `${label} (${shortId(session.sessionId)})`,
        titleRanges: [],
        rank,
        qualityClass: 'exact-visible',
        lastActiveAt: sessionUpdatedTimestamp(session),
        order,
        leading: <History className="size-4 text-muted-foreground" aria-hidden="true" />,
        line: (
          <span className="truncate text-muted-foreground">
            {isChat ? `Restore ${label} chat` : `Resume ${label} session`}
            {session.branch ? ` · ${session.branch}` : ''}
          </span>
        ),
        trailing: (
          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
            {shortId(session.structuredSession?.sessionId ?? session.sessionId)}
          </span>
        ),
        onSelect: () => {
          void resumeCliSessionFromPalette(session)
        }
      })
    }

    for (const [index, session] of (activeState?.sessions ?? []).entries()) {
      pushAiVaultSession(session, index)
    }
    if (activeState?.probedCli) {
      pushAiVaultSession(activeState.probedCli, results.length)
    }

    const probedStructured = activeState?.probedStructured
    if (
      probedStructured &&
      !emittedSessionIds.has(probedStructured.sessionId.toLowerCase()) &&
      !openSessionIds?.has(probedStructured.sessionId.toLowerCase())
    ) {
      emittedSessionIds.add(probedStructured.sessionId.toLowerCase())
      results.push({
        id: `history-structured:${probedStructured.executionHostId}:${probedStructured.sessionId}`,
        title: `Restore chat ${shortId(probedStructured.sessionId)}`,
        titleRanges: [],
        rank,
        qualityClass: 'exact-visible',
        lastActiveAt: null,
        order: results.length,
        leading: <History className="size-4 text-muted-foreground" aria-hidden="true" />,
        line: <span className="truncate text-muted-foreground">Reopen historical chat tab</span>,
        trailing: (
          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
            {shortId(probedStructured.sessionId)}
          </span>
        ),
        onSelect: () => {
          void restoreStructuredSessionFromPalette({
            sessionId: probedStructured.sessionId,
            workspaceId: probedStructured.workspaceId,
            executionHostId: probedStructured.executionHostId,
            target: probedStructured.target
          })
        }
      })
    }

    // Explicit fallback only when the user pasted an explicit session reference and probing settled empty.
    if (results.length === 0 && parsed.hasExplicitPrefix && activeState?.settled) {
      results.push({
        id: `history-fallback:${targetSessionId}`,
        title: `Restore session ${shortId(targetSessionId)}`,
        titleRanges: [],
        rank,
        qualityClass: 'exact-visible',
        lastActiveAt: null,
        order: 0,
        leading: <History className="size-4 text-muted-foreground" aria-hidden="true" />,
        line: (
          <span className="truncate text-muted-foreground">
            Attempt to reopen historical chat by session ID
          </span>
        ),
        trailing: (
          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
            {shortId(targetSessionId)}
          </span>
        ),
        onSelect: () => {
          void restoreStructuredSessionFromPalette({
            sessionId: targetSessionId,
            workspaceId: ''
          })
        }
      })
    }

    if (results.length === 0) {
      return null
    }

    return {
      id: TAB_REFERENCE_HISTORY_PALETTE_SOURCE_ID,
      sectionLabel: (t) =>
        t('auto.components.WorktreeJumpPalette.historicalTabRestore', 'Historical Tabs'),
      emptyQueryCap: 0,
      typedPlacement: 'before-workspaces',
      // Must stay false so matching Open Tabs always lead above historical restore rows.
      leadsOnTie: false,
      results
    }
  }, [
    alreadyOpen,
    openSessionIds,
    otherWindowOverview,
    parsed,
    probeState,
    queryKey,
    targetSessionId,
    visible
  ])
}
