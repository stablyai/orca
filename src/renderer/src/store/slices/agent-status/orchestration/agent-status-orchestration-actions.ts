import { createDraftOverlay } from '@/store/status-transaction/draft-overlay'
import { linkRecordWrite } from '@/store/record-transitions/keyed-record-transitions'
import {
  canonicalOrchestrationForRow,
  recordOrchestrationProducer,
  orchestrationProducer
} from '@/runtime/agent-orchestration/visible-agent-orchestration'
import {
  aliasKey,
  hasSharedRowAlias,
  rowIdentities,
  type RowIdentities
} from '@/runtime/agent-orchestration/orchestration-row-identities'
import { remoteRowContextsFor } from '@/runtime/agent-orchestration/remote-row-orchestration'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type {
  AgentStatusEntry,
  AgentStatusOrchestrationContext
} from '#shared/agent-status/contracts/agent-status-types'
import type { AppState } from '@/store/types'
import type {
  AgentStatusSlice,
  RuntimeAgentOrchestrationUpdateOptions
} from '../contracts/agent-status-slice-contract'
import type { AgentStatusRuntime } from '../status-ownership/agent-status-runtime'
import {
  getAgentRowGeneratedTitleText,
  orchestrationLabelsMatchLiveDispatch
} from '#shared/agent-status/presentation/agent-row-primary-text'
import {
  mergeCurrentOrchestrationContext,
  orchestrationContextsEqual
} from './agent-status-orchestration-context'

const EMPTY_CONTEXTS: Record<string, AgentStatusOrchestrationContext> = {}
const EMPTY_KEY_SET: ReadonlySet<string> = new Set()
const reconciledProducer = new WeakMap<Record<string, AgentStatusOrchestrationContext>, string>()

function reconcileHostContexts(
  previous: Record<string, AgentStatusOrchestrationContext>,
  entries: Record<string, AgentStatusOrchestrationContext>,
  producerHost: string,
  options?: RuntimeAgentOrchestrationUpdateOptions
) {
  if (entries === previous && reconciledProducer.get(entries) === producerHost) {
    return { reconciled: previous, runtimeMapChanged: false, changedKeys: EMPTY_KEY_SET }
  }
  if (options && options.base === previous && reconciledProducer.get(previous) === producerHost) {
    for (const key of options.changedKeys) {
      if (Object.hasOwn(entries, key)) {
        recordOrchestrationProducer(entries[key], producerHost)
      }
    }
    const runtimeMapChanged = options.changedKeys.size > 0
    const reconciled = runtimeMapChanged
      ? linkRecordWrite(entries, previous, options.changedKeys)
      : previous
    reconciledProducer.set(reconciled, producerHost)
    return { reconciled, runtimeMapChanged, changedKeys: options.changedKeys }
  }
  const reconciled: Record<string, AgentStatusOrchestrationContext> = Object.fromEntries([])
  let runtimeMapChanged = Object.keys(previous).length !== Object.keys(entries).length
  for (const [key, context] of Object.entries(entries)) {
    const old = Object.hasOwn(previous, key) ? previous[key] : undefined
    const value =
      old !== undefined &&
      orchestrationProducer(old) === producerHost &&
      orchestrationContextsEqual(old, context)
        ? old
        : context
    reconciled[key] = value
    recordOrchestrationProducer(value, producerHost)
    if (value !== old) {
      runtimeMapChanged = true
    }
  }
  const next = runtimeMapChanged ? reconciled : previous
  reconciledProducer.set(next, producerHost)
  const changedKeys = runtimeMapChanged ? null : EMPTY_KEY_SET
  return { reconciled: next, runtimeMapChanged, changedKeys }
}

function collectIncrementalPaneKeys(
  statusDiff: ReadonlySet<string>,
  changedKeys: ReadonlySet<string>,
  rows: RowIdentities
): Iterable<string> | null {
  if (changedKeys.size === 0) {
    return statusDiff
  }
  const paneKeys = new Set(statusDiff)
  for (const key of changedKeys) {
    const alias = aliasKey(LOCAL_EXECUTION_HOST_ID, key)
    if (hasSharedRowAlias(rows, alias)) {
      return null
    }
    paneKeys.add(key)
    const aliased = rows.aliases.get(alias)
    if (aliased) {
      paneKeys.add(aliased)
    }
  }
  return paneKeys
}

/** A host with no contexts left drops out, as when it is removed or unpaired. */
function withHost(
  s: Pick<AgentStatusSlice, 'remoteAgentOrchestrationByHost'>,
  host: string,
  contexts: Record<string, AgentStatusOrchestrationContext>
): AgentStatusSlice['remoteAgentOrchestrationByHost'] {
  if (Object.keys(contexts).length > 0) {
    return { ...s.remoteAgentOrchestrationByHost, [host]: contexts }
  }
  const { [host]: _removed, ...rest } = s.remoteAgentOrchestrationByHost
  return rest
}

export function createAgentStatusOrchestrationActions(
  runtime: AgentStatusRuntime
): Pick<AgentStatusSlice, 'setRuntimeAgentOrchestrationByPaneKey'> {
  const { get, set } = runtime
  let lastEnriched: {
    status: AppState['agentStatusByPaneKey']
    rows: RowIdentities
    remoteRows: Record<string, AgentStatusOrchestrationContext>
    local: AppState['runtimeAgentOrchestrationByPaneKey']
    remoteByHost: AppState['remoteAgentOrchestrationByHost']
  } | null = null
  return {
    setRuntimeAgentOrchestrationByPaneKey: (
      entries: Record<string, AgentStatusOrchestrationContext>,
      producerHost = LOCAL_EXECUTION_HOST_ID,
      options?: RuntimeAgentOrchestrationUpdateOptions
    ) => {
      const generatedTitleUpdates: AgentStatusEntry[] = []
      const stagedEnriched: { value: typeof lastEnriched } = { value: null }
      set((s, changedPaneKeys) => {
        // Each host's contexts live apart, so one host's reply never overwrites another's same pane key.
        const local = producerHost === LOCAL_EXECUTION_HOST_ID
        const previous = local
          ? s.runtimeAgentOrchestrationByPaneKey
          : (s.remoteAgentOrchestrationByHost[producerHost] ?? EMPTY_CONTEXTS)
        const { reconciled, runtimeMapChanged, changedKeys } = reconcileHostContexts(
          previous,
          entries,
          producerHost,
          options
        )
        const remoteByHost =
          !local && runtimeMapChanged
            ? withHost(s, producerHost, reconciled)
            : s.remoteAgentOrchestrationByHost
        // A repeated reply still applies to status rows that arrived since the last sync.
        const canonicalState = runtimeMapChanged
          ? createDraftOverlay(
              s,
              local
                ? { runtimeAgentOrchestrationByPaneKey: reconciled }
                : { remoteAgentOrchestrationByHost: remoteByHost }
            )
          : s
        let nextLive = s.agentStatusByPaneKey
        let liveChanged = false
        let paneKeysToCheck: Iterable<string> | null = EMPTY_KEY_SET
        if (s.agentStatusByPaneKey.size > 0) {
          const rows = rowIdentities(canonicalState)
          const remoteRows = remoteRowContextsFor(canonicalState)
          const statusDiff = lastEnriched
            ? s.agentStatusByPaneKey.rowChangesSince(lastEnriched.status)
            : null
          paneKeysToCheck =
            changedKeys &&
            lastEnriched &&
            statusDiff &&
            lastEnriched.rows === rows &&
            lastEnriched.remoteRows === remoteRows &&
            lastEnriched.local === s.runtimeAgentOrchestrationByPaneKey &&
            lastEnriched.remoteByHost === s.remoteAgentOrchestrationByHost &&
            (local || !runtimeMapChanged)
              ? collectIncrementalPaneKeys(statusDiff, changedKeys, rows)
              : null
          stagedEnriched.value = {
            status: nextLive,
            rows,
            remoteRows,
            local: local ? reconciled : s.runtimeAgentOrchestrationByPaneKey,
            remoteByHost
          }
        }

        for (const paneKey of paneKeysToCheck ?? s.agentStatusByPaneKey.keys()) {
          const liveEntry = nextLive.get(paneKey)
          if (liveEntry) {
            const runtimeOrchestration = canonicalOrchestrationForRow(canonicalState, paneKey)
            if (!runtimeOrchestration) {
              continue
            }
            const merged = mergeCurrentOrchestrationContext(
              liveEntry.orchestration,
              runtimeOrchestration
            )
            if (merged !== liveEntry.orchestration) {
              liveChanged = true
              const nextEntry = { ...liveEntry, orchestration: merged }
              changedPaneKeys.add(paneKey)
              nextLive = nextLive.replace([[paneKey, nextEntry]])
              // Why: only replace titles when labels match the live dispatch taskId; sticky completed context must not rename a later turn.
              if (
                (merged.displayName?.trim() || merged.taskTitle?.trim()) &&
                orchestrationLabelsMatchLiveDispatch({
                  prompt: nextEntry.prompt,
                  orchestration: merged
                })
              ) {
                generatedTitleUpdates.push(nextEntry)
              }
            }
          }
        }

        if (stagedEnriched.value) {
          stagedEnriched.value.status = nextLive
        }
        if (!runtimeMapChanged && !liveChanged) {
          return s
        }

        return {
          ...(runtimeMapChanged
            ? local
              ? { runtimeAgentOrchestrationByPaneKey: reconciled }
              : { remoteAgentOrchestrationByHost: remoteByHost }
            : {}),
          ...(liveChanged ? { agentStatusByPaneKey: nextLive } : {}),
          ...(liveChanged ? { agentStatusEpoch: s.agentStatusEpoch + 1 } : {})
        }
      })
      const nextEnriched = stagedEnriched.value
      const committed = nextEnriched ? get() : null
      lastEnriched =
        nextEnriched &&
        committed &&
        committed.agentStatusByPaneKey === nextEnriched.status &&
        committed.agentStatusByPaneKey.rowChangesSince(committed.agentStatusByPaneKey) !== null &&
        committed.runtimeAgentOrchestrationByPaneKey === nextEnriched.local &&
        committed.remoteAgentOrchestrationByHost === nextEnriched.remoteByHost
          ? nextEnriched
          : null
      for (const entry of generatedTitleUpdates) {
        get().setGeneratedTabTitleFromAgentPrompt(
          entry.paneKey,
          getAgentRowGeneratedTitleText(entry),
          {
            replaceExistingGeneratedTitle: true
          }
        )
      }
    }
  }
}
