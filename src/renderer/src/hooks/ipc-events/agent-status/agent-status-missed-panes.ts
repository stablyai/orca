import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { getTerminalTabOwnerWorktreeId } from '@/store/terminals/ownership/terminal-tab-owner-index'
import {
  agentPaneAuthorityMoves,
  resolveAgentPaneAuthorityKey
} from '@/store/slices/agent-status/pane-authority/agent-pane-authority'
import { useAppStore } from '../../../store/index'
import type { AppState } from '../../../store/types'
import type {
  AgentStatusApplyResult,
  AgentStatusBatchEvent,
  PendingAgentStatusEvent
} from './agent-status-bridge-types'
import {
  createAgentStatusPaneRoutingIndex,
  resolvePaneKeyFromRoutingIndex
} from './agent-status-pane-routing-index'

const FIRST_SWEEP_SIZE = 1024

const isStateEvent = (data: AgentStatusIpcPayload): boolean =>
  data.programStatusOnly !== true && data.providerSessionOnly !== true

/** Panes whose last event the bounded queue dropped; each is read once from the hook server when it loads. */
export function createMissedAgentPanes(
  pending: readonly PendingAgentStatusEvent[],
  burst: readonly AgentStatusIpcPayload[],
  applyBatch: (events: readonly AgentStatusBatchEvent[]) => AgentStatusApplyResult[]
) {
  /** Pane key to the restart id its dropped event carried, which the hook server sends only once. */
  const missed = new Map<string, string | undefined>()
  const due = new Set<string>()
  /** Panes that got a newer event or a clear while the read was open. */
  let changed: Set<string> | null = null
  let generation = 0
  let scheduled = false
  let sweepSize = FIRST_SWEEP_SIZE
  let moves = agentPaneAuthorityMoves()

  const run = (): void => {
    if (scheduled || changed || due.size === 0) {
      return
    }
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      void readDuePanes()
    })
  }

  const note = (events: readonly { data: AgentStatusIpcPayload }[]): void => {
    for (const { data } of events) {
      if (isStateEvent(data)) {
        missed.set(data.paneKey, data.authorityRestartId ?? missed.get(data.paneKey))
        due.add(data.paneKey)
        changed?.add(data.paneKey)
      }
    }
    run()
  }

  /** Main's own queues deliver these, alerts included. */
  const queuedPanes = (): Set<string> =>
    new Set(
      [...pending.map((event) => event.data), ...burst]
        .filter(isStateEvent)
        .map((data) => resolveAgentPaneAuthorityKey(data.paneKey))
    )

  const takeDuePanes = (state: AppState): string[] => {
    const sweep = missed.size >= sweepSize
    const queued = queuedPanes()
    const index = createAgentStatusPaneRoutingIndex(state)
    const taken: string[] = []
    for (const paneKey of sweep ? missed.keys() : due) {
      const owner = resolveAgentPaneAuthorityKey(paneKey)
      if (queued.has(owner)) {
        continue
      }
      due.delete(paneKey)
      if (missed.has(paneKey) && (sweep || resolvePaneKeyFromRoutingIndex(index, owner).exists)) {
        taken.push(paneKey)
      }
    }
    return taken
  }

  const applyReply = (asked: readonly string[], rows: readonly AgentStatusIpcPayload[]): void => {
    const seen = changed
    const newer = queuedPanes()
    seen?.forEach((paneKey) => newer.add(resolveAgentPaneAuthorityKey(paneKey)))
    const taken: typeof missed = new Map()
    const restartIds: typeof missed = new Map()
    for (const paneKey of asked) {
      const owner = resolveAgentPaneAuthorityKey(paneKey)
      if (!newer.has(owner)) {
        taken.set(paneKey, missed.get(paneKey))
        restartIds.set(owner, taken.get(paneKey) ?? restartIds.get(owner))
        missed.delete(paneKey)
      } else {
        due.add(paneKey)
      }
    }
    try {
      const events = rows
        .filter((row) => !newer.has(resolveAgentPaneAuthorityKey(row.paneKey)))
        .map((row) => ({
          data: { ...row, authorityRestartId: restartIds.get(row.paneKey) },
          replay: true,
          retry: true
        }))
      const results = applyBatch(events)
      note(events.filter((_event, index) => results[index] === 'pending'))
      sweepSize = Math.max(FIRST_SWEEP_SIZE, missed.size * 2)
    } catch (err) {
      taken.forEach((restartId, paneKey) => {
        missed.set(paneKey, missed.has(paneKey) ? missed.get(paneKey) : restartId)
        due.add(paneKey)
      })
      throw err
    } finally {
      changed = changed === seen ? null : changed
    }
  }

  /** Outdates the open read and leaves every mark due, for the next state event or tab change. */
  const voidRead = (): void => {
    generation += 1
    changed = null
    missed.forEach((_restartId, paneKey) => due.add(paneKey))
  }

  const readDuePanes = async (): Promise<void> => {
    const state = useAppStore.getState()
    const asked = !changed && state.workspaceSessionReady ? takeDuePanes(state) : []
    if (asked.length === 0) {
      return
    }
    changed = new Set()
    const current = ++generation
    try {
      const rows = await window.api.agentStatus.getSnapshot(
        asked.flatMap((paneKey) => [paneKey, resolveAgentPaneAuthorityKey(paneKey)])
      )
      if (current === generation && useAppStore.getState().workspaceSessionReady) {
        applyReply(asked, rows)
        run()
      }
    } catch (err) {
      console.warn('[agent-status] failed to read missed panes:', err)
      if (current === generation) {
        voidRead()
      }
    }
  }

  return {
    note,
    /** A state event was applied, or the pane was cleared. */
    settled: (paneKey: string): void => {
      changed?.add(paneKey)
      missed.delete(paneKey)
      run()
    },
    voidRead,
    onStoreUpdate: (state: AppState, previous: AppState): void => {
      const moved = moves !== agentPaneAuthorityMoves()
      moves = agentPaneAuthorityMoves()
      if (
        !moved &&
        state.tabsByWorktree === previous.tabsByWorktree &&
        state.terminalLayoutsByTabId === previous.terminalLayoutsByTabId
      ) {
        return
      }
      for (const paneKey of missed.keys()) {
        const tabId = parsePaneKey(resolveAgentPaneAuthorityKey(paneKey))?.tabId
        if (tabId && getTerminalTabOwnerWorktreeId(state.tabsByWorktree, tabId)) {
          due.add(paneKey)
        }
      }
      run()
    },
    dispose: (): void => {
      generation += 1
      missed.clear()
    }
  }
}
