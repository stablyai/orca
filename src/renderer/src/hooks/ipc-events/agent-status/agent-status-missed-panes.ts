import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { getTerminalTabOwnerWorktreeId } from '@/store/terminals/ownership/terminal-tab-owner-index'
import {
  agentPaneAuthorityMoves,
  resolveAgentPaneAuthorityKey
} from '@/store/slices/agent-status/pane-authority/agent-pane-authority'
import {
  FIRST_AGENT_STATUS_SWEEP_SIZE,
  nextAgentStatusSweepSize
} from '@/store/slices/agent-status/projection/agent-status-projection-state'
import { useAppStore } from '../../../store/index'
import type { AppState } from '../../../store/types'
import {
  workspaceSessionReadyGate,
  type AgentStatusApplyResult,
  type AgentStatusBatchEvent,
  type AgentStatusReadyGate,
  type PendingAgentStatusEvent
} from './agent-status-bridge-types'
import {
  createAgentStatusPaneRoutingIndex,
  resolvePaneKeyFromRoutingIndex
} from './agent-status-pane-routing-index'

const READ_DELAY_MS = 1_500

const isStateEvent = (data: AgentStatusIpcPayload): boolean =>
  data.programStatusOnly !== true && data.providerSessionOnly !== true

/** Panes whose last event the bounded queue dropped; each is read once from the hook server when it loads. */
export function createMissedAgentPanes(
  pending: readonly PendingAgentStatusEvent[],
  burst: readonly AgentStatusIpcPayload[],
  applyBatch: (events: readonly AgentStatusBatchEvent[]) => AgentStatusApplyResult[],
  isReady: AgentStatusReadyGate = workspaceSessionReadyGate
) {
  /** Pane key to the restart id its dropped event carried, which the hook server sends only once. */
  const missed = new Map<string, string | undefined>()
  /** Insertion-ordered earliest read time per loaded pane; active agents settle by live push first. */
  const due = new Map<string, number>()
  /** Panes that got a newer event or a clear while the read was open. */
  let changed: Set<string> | null = null
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  let sweepSize = FIRST_AGENT_STATUS_SWEEP_SIZE
  let moves = agentPaneAuthorityMoves()

  const markDue = (paneKey: string, now: number): void => {
    if (!due.has(paneKey)) {
      due.set(paneKey, now + READ_DELAY_MS)
    }
  }

  const markLoaded = (tabs: AppState['tabsByWorktree'], keys: Iterable<string>): void => {
    const now = Date.now()
    const sweep = missed.size >= sweepSize
    for (const paneKey of keys) {
      const tabId = parsePaneKey(resolveAgentPaneAuthorityKey(paneKey))?.tabId
      if (sweep || (tabId && getTerminalTabOwnerWorktreeId(tabs, tabId))) {
        markDue(paneKey, now)
      }
    }
  }

  const run = (): void => {
    const nextAt = due.values().next().value
    if (timer !== null || changed || nextAt === undefined) {
      return
    }
    timer = globalThis.setTimeout(
      () => {
        timer = null
        void readDuePanes()
      },
      Math.max(0, nextAt - Date.now())
    )
  }

  const note = (events: readonly { data: AgentStatusIpcPayload }[]): void => {
    const added: string[] = []
    for (const { data } of events) {
      if (isStateEvent(data)) {
        missed.set(data.paneKey, data.authorityRestartId ?? missed.get(data.paneKey))
        changed?.add(data.paneKey)
        added.push(data.paneKey)
      }
    }
    if (added.length > 0) {
      markLoaded(useAppStore.getState().tabsByWorktree, added)
      run()
    }
  }

  /** Main's own queues deliver these, alerts included. */
  const queuedPanes = (): Set<string> =>
    new Set(
      [...pending.map((event) => event.data), ...burst]
        .filter(isStateEvent)
        .map((data) => resolveAgentPaneAuthorityKey(data.paneKey))
    )

  const takeDuePanes = (state: AppState): string[] => {
    const now = Date.now()
    const sweep = missed.size >= sweepSize
    const queued = queuedPanes()
    const index = createAgentStatusPaneRoutingIndex(state)
    const taken: string[] = []
    for (const paneKey of sweep ? missed.keys() : [...due.keys()]) {
      if (!sweep && (due.get(paneKey) ?? 0) > now) {
        break
      }
      const owner = resolveAgentPaneAuthorityKey(paneKey)
      due.delete(paneKey)
      if (
        !missed.has(paneKey) ||
        (!sweep && !resolvePaneKeyFromRoutingIndex(index, owner).exists)
      ) {
        continue
      }
      if (queued.has(owner)) {
        due.set(paneKey, now + READ_DELAY_MS)
        continue
      }
      taken.push(paneKey)
    }
    return taken
  }

  const applyReply = (asked: readonly string[], rows: readonly AgentStatusIpcPayload[]): void => {
    const now = Date.now()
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
        markDue(paneKey, now)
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
      sweepSize = nextAgentStatusSweepSize(missed.size)
    } catch (err) {
      taken.forEach((restartId, paneKey) => {
        missed.set(paneKey, missed.has(paneKey) ? missed.get(paneKey) : restartId)
        markDue(paneKey, now)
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
    markLoaded(useAppStore.getState().tabsByWorktree, missed.keys())
  }

  const readDuePanes = async (): Promise<void> => {
    const state = useAppStore.getState()
    const asked = !changed && isReady(state) ? takeDuePanes(state) : []
    if (asked.length === 0) {
      run()
      return
    }
    changed = new Set()
    const current = ++generation
    try {
      const rows = await window.api.agentStatus.getSnapshot(
        asked.flatMap((paneKey) => [paneKey, resolveAgentPaneAuthorityKey(paneKey)])
      )
      if (current === generation && isReady(useAppStore.getState())) {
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
      due.delete(paneKey)
      run()
    },
    voidRead,
    onStoreUpdate: (state: AppState, previous: AppState): void => {
      const moved = moves !== agentPaneAuthorityMoves()
      moves = agentPaneAuthorityMoves()
      const opened = state.activeWorktreeId !== previous.activeWorktreeId
      const topology =
        moved ||
        state.tabsByWorktree !== previous.tabsByWorktree ||
        state.terminalLayoutsByTabId !== previous.terminalLayoutsByTabId
      if (!opened && !topology) {
        return
      }
      if (opened && state.activeWorktreeId) {
        const forgotten = state.agentStatusByPaneKey.projection.forgotten()
        if (forgotten.size > 0) {
          const index = createAgentStatusPaneRoutingIndex(state)
          const now = Date.now()
          for (const paneKey of forgotten) {
            const owner = resolveAgentPaneAuthorityKey(paneKey)
            const resolved = resolvePaneKeyFromRoutingIndex(index, owner)
            if (state.agentStatusByPaneKey.has(owner) || !resolved.exists) {
              forgotten.delete(paneKey)
            } else if (resolved.owningWorktreeId === state.activeWorktreeId) {
              forgotten.delete(paneKey)
              if (!missed.has(paneKey)) {
                missed.set(paneKey, undefined)
              }
              markDue(paneKey, now)
            }
          }
        }
      }
      if (topology) {
        markLoaded(state.tabsByWorktree, missed.keys())
      }
      run()
    },
    dispose: (): void => {
      generation += 1
      if (timer !== null) {
        globalThis.clearTimeout(timer)
        timer = null
      }
      missed.clear()
      due.clear()
    }
  }
}
