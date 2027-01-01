import type {
  AgentStatusChange,
  AgentStatusChangeListener
} from '../contracts/agent-status-contract'
import type { TerminalTypeBucket } from './agent-status-projection-terminal-types'
import { AgentRowDisplayIndex } from './agent-row-display-index'
import type { AgentStatusProjectionInputs } from './agent-status-projection-inputs'
import type {
  AgentType,
  AgentStatusEntry,
  AgentStatusOrchestrationContext
} from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { markCensusBorrowedValues } from '@/diagnostics/memory/census-borrowed-values'
import { KeyedDeadlines } from '../../../../../../shared/collections/keyed-deadlines'
import type { TabAgentPane } from '@/lib/agent-session/tab-identity/tab-agent-status-index'
import { structuralValuesEqualIgnoringUndefined as equal } from '../../../../../../shared/collections/structural-value-equality'
import { resolveAgentPaneAuthorityKey } from '../pane-authority/agent-pane-authority'
import { getTabIdFromPaneKey } from '../pane-authority/agent-status-pane-key-tab-binding'
import {
  FLAGS,
  type Contribution,
  type DashboardCounts,
  EMPTY_COUNTS,
  type CountedRow,
  type Candidate,
  type Bucket,
  bucket
} from './agent-status-projection-types'

export const FIRST_AGENT_STATUS_SWEEP_SIZE = 1024

export function nextAgentStatusSweepSize(remaining: number): number {
  return Math.max(FIRST_AGENT_STATUS_SWEEP_SIZE, remaining * 2)
}

class SweepingKeySet {
  readonly keys = new Set<string>()
  sweepSize = FIRST_AGENT_STATUS_SWEEP_SIZE

  add(key: string, keep: (key: string) => boolean): void {
    this.keys.add(key)
    if (this.keys.size < this.sweepSize) {
      return
    }
    for (const candidate of this.keys) {
      if (!keep(candidate)) {
        this.keys.delete(candidate)
      }
    }
    this.sweepSize = nextAgentStatusSweepSize(this.keys.size)
  }

  clear(): void {
    this.keys.clear()
    this.sweepSize = FIRST_AGENT_STATUS_SWEEP_SIZE
  }

  capture(): SweepingKeySet {
    const captured = new SweepingKeySet()
    for (const key of this.keys) {
      captured.keys.add(key)
    }
    captured.sweepSize = this.sweepSize
    return captured
  }
}

export class AgentStatusProjectionState {
  display = new AgentRowDisplayIndex()
  readonly terminalTypes = new Map<string, TerminalTypeBucket>()
  activeAgentCount = 0
  readonly transitionListeners = new Set<AgentStatusChangeListener>()
  readonly transitionBatches: (readonly AgentStatusChange[])[] = []
  activeDashboardOwners: Set<string> | null = new Set<string>()
  readonly countedRows = new Map<string, CountedRow>()
  readonly countsByWorktree = new Map<string, DashboardCounts>()
  dashboardTotals: DashboardCounts = EMPTY_COUNTS
  /** Moves whenever a counted agent, its parent or the shown workspaces may have changed. */
  dashboardRowsRevision = 0
  countsWithoutChildren?: { revision: number; showIdle: boolean; counts: DashboardCounts }
  readonly listeners = new Map<string, Set<() => void>>()
  readonly changedKeys = new Set<string>()
  fullResync = false
  readonly changeListeners = new Set<(keys: ReadonlySet<string> | null) => void>()
  readonly notices = new Set<string>()
  notifying = false
  // Stored in an ES private slot (non-enumerable) so memory-census walks do not double-count
  // shared sibling slice references retained here for topology diffing.
  #inputs: AgentStatusProjectionInputs | null = null
  get inputs(): AgentStatusProjectionInputs | null {
    return this.#inputs
  }
  set inputs(value: AgentStatusProjectionInputs | null) {
    this.#inputs = value
  }
  /** Remote contexts applied to rows at the last publish, to tell which rows a host's reply moved. */
  remoteRows: Readonly<Record<string, AgentStatusOrchestrationContext>> = {}
  // Rows of tabsByWorktree and unifiedTabsByWorktree: those slices report them to the memory census.
  readonly tabs = markCensusBorrowedValues(new Map<string, TerminalTab>())
  readonly tabWorktrees = new Map<string, string>()
  readonly represented = markCensusBorrowedValues(new Map<string, Tab>())
  readonly orphanOwners = new Map<string, string>()
  readonly orphansByOwner = new Map<string, Set<string>>()
  readonly handleByKey = new Map<string, string>()
  readonly keysByHandle = new Map<string, Set<string>>()
  readonly acceptedByTab = new Map<string, Set<string>>()
  /** The tab each accepted key is filed under: a chat's tab can't be re-derived once it changed. */
  readonly acceptedTabByKey = new Map<string, string>()
  readonly worktrees = new Map<string, Bucket>()
  readonly mobileKeys = new Map<string, Set<string>>()
  readonly mobileOwners = new Map<string, string>()
  readonly mobileOutputs = new Map<string, ReadonlyMap<string, AgentStatusEntry>>()
  readonly rows = new Map<string, DashboardAgentRow>()
  readonly rowsForSource = new Map<string, readonly string[]>()
  readonly ownerForSource = new Map<string, string>()
  readonly fallbackRows = new Map<string, DashboardAgentRow>()
  readonly fallbackByTab = new Map<string, Set<string>>()
  readonly unsupportedRows = new Map<string, AgentStatusEntry>()
  readonly contributions = new Map<string, Contribution>()
  readonly suppressed = new Map<string, number>()
  readonly suppressionsBySource = new Map<string, readonly string[]>()
  readonly ranks = new Map<string, number>()
  readonly tabTypes: Record<string, AgentType> = {}
  readonly unsafeTabs: Record<string, true> = {}
  tabProjection = {
    tabAgentTypesByTabId: this.tabTypes,
    nativeChatTabWideFallbackUnsafeTabsById: this.unsafeTabs,
    revision: 0
  }
  nextRank = 0
  nextRowRevision = 0
  /** Workspaces whose rows, arrangement or summary moved in the commit being published. */
  readonly touchedWorktrees = new Set<string>()
  freshEvidence = 0
  /** Bumped when a source gains or loses its workspace row. */
  rowOwnersRevision = 0
  readonly candidates = new Map<string, Candidate>()
  deadCandidates = new KeyedDeadlines()
  freshCandidates = new KeyedDeadlines()
  liveDoneCandidates = new KeyedDeadlines()
  candidateExpiries = new KeyedDeadlines()
  forgotten = new SweepingKeySet()
  forgottenChats = new SweepingKeySet()
  readonly icons = new Map<string, { tabId: string; done: boolean; pane: TabAgentPane }>()
  readonly iconsByTab = new Map<
    string,
    {
      live: Set<string>
      done: Set<string>
      liveOutput?: readonly TabAgentPane[]
      doneOutput?: readonly TabAgentPane[]
    }
  >()
  readonly fullRows = new Map<string, { revision: number; rows: DashboardAgentRow[] }>()
  readonly fullEntries = new Map<string, { revision: number; entries: AgentStatusEntry[] }>()
  getBucket(owner: string): Bucket {
    let b = this.worktrees.get(owner)
    if (!b) {
      this.worktrees.set(owner, (b = bucket()))
    }
    return b
  }
  replaceIcon(key: string, icon: { tabId: string; done: boolean }, add: boolean): void {
    let bucket = this.iconsByTab.get(icon.tabId)
    if (!bucket) {
      this.iconsByTab.set(icon.tabId, (bucket = { live: new Set(), done: new Set() }))
    }
    const field = icon.done ? 'done' : 'live'
    if (add) {
      bucket[field].add(key)
    } else {
      bucket[field].delete(key)
    }
    bucket[icon.done ? 'doneOutput' : 'liveOutput'] = undefined
    if (!bucket.live.size && !bucket.done.size) {
      this.iconsByTab.delete(icon.tabId)
    }
  }
  replaceContribution(key: string, next: Contribution | undefined): void {
    const previous = this.contributions.get(key)
    if (equal(previous, next)) {
      return
    }
    if (previous?.fresh) {
      this.freshEvidence--
    }
    if (next?.fresh) {
      this.freshEvidence++
    }
    const deltas = new Map<string, Map<string, number>>()
    const contribute = (c: Contribution, sign: 1 | -1) => {
      let counts = deltas.get(c.worktreeId)
      if (!counts) {
        deltas.set(c.worktreeId, (counts = new Map()))
      }
      const counters = [
        ...c.flags,
        ...c.panes.map((id) => `pane\0${id}`),
        ...c.stale.map((id) => `stale\0${id}`)
      ]
      if (c.titleState === 'blocked' || c.titleState === 'waiting') {
        counters.push('titlePermission')
      }
      if (c.titleState === 'working') {
        counters.push('titleWorking')
      }
      for (const counter of counters) {
        counts.set(counter, (counts.get(counter) ?? 0) + sign)
      }
    }
    if (previous) {
      contribute(previous, -1)
    }
    if (next) {
      contribute(next, 1)
    }
    for (const [owner, deltasForOwner] of deltas) {
      const b = this.getBucket(owner)
      let changed = false
      for (const [counter, delta] of deltasForOwner) {
        if (!delta) {
          continue
        }
        const before = b.counts.get(counter) ?? 0,
          after = this.adjustCounter(b, counter, delta)
        if (Boolean(before) === Boolean(after)) {
          continue
        }
        if (counter.startsWith('pane\0') || counter.startsWith('stale\0')) {
          const [prefix, tab, pane] = counter.split('\0'),
            field = prefix === 'pane' ? 'agentStatusPaneIdsByTabId' : 'stalePaneIdsByTabId'
          const byTab = b.summary[field],
            panes = byTab[tab]
          if (after) {
            const set = new Set(panes)
            set.add(pane)
            byTab[tab] = set
          } else {
            const set = new Set(panes)
            set.delete(pane)
            if (set.size) {
              byTab[tab] = set
            } else {
              delete byTab[tab]
            }
          }
          changed = true
        } else if (FLAGS.some((flag) => flag === counter)) {
          changed = true
        }
      }
      if (changed) {
        const summary = { ...b.summary, revision: (b.summary.revision ?? 0) + 1 }
        for (const flag of FLAGS) {
          summary[flag] = (b.counts.get(flag) ?? 0) > 0
        }
        b.summary = summary
        this.touchedWorktrees.add(owner)
      }
    }
    if (previous) {
      for (const heap of this.getBucket(previous.worktreeId).attention) {
        heap.delete(key)
      }
    }
    if (next && next.attention.cls < 5) {
      this.getBucket(next.worktreeId).attention[next.attention.cls - 1].set(
        key,
        -next.attention.attentionTimestamp
      )
    }
    if (next) {
      this.contributions.set(key, next)
    } else {
      this.contributions.delete(key)
    }
  }
  noteForgotten(key: string, chat: boolean): void {
    if (chat) {
      this.forgottenChats.add(key, (candidate) => this.represented.has(candidate))
      return
    }
    this.forgotten.add(key, (candidate) => {
      const tabId = getTabIdFromPaneKey(resolveAgentPaneAuthorityKey(candidate))
      return tabId !== null && this.tabs.has(tabId)
    })
  }
  clearForgotten(key: string): void {
    this.forgotten.keys.delete(key)
    this.forgottenChats.keys.delete(key)
  }
  adjustCounter(b: Bucket, key: string, delta: number): number {
    const count = (b.counts.get(key) ?? 0) + delta
    if (count) {
      b.counts.set(key, count)
    } else {
      b.counts.delete(key)
    }
    return count
  }
}
