import { useEffect, useRef, useState } from 'react'
import {
  isOwnWorkspaceKey,
  ownWorkspaceEntries
} from '@/lib/workspace/ownership/own-workspace-entries'
import { choiceRevision } from './snooze/snooze-history'
import type { SavedThread } from './thread-record'

const MAX_ATTEMPTS = 3
const RETRY_DELAY_MS = 2000

type OpenThreads = {
  visible: ReadonlySet<string>
  records: ReadonlyMap<string, SavedThread>
}

type ClosedRecords = { values(): Iterable<SavedThread> }

export type AutoDoneTabsStore = {
  tabsByWorktree: Record<string, readonly { id: string }[]>
  activityTabs: Record<string, readonly { contentType: string; entityId: string }[]>
  structuredTabs: readonly { entityId: string; worktreeId: string }[]
}

type TargetState = {
  records: Map<string, RecordState>
}

type RecordState = {
  revision: number
  attempts: number
  nextAttemptAt?: number
  inFlight: boolean
  ignored: boolean
}

type ProcessContext = {
  opened: OpenThreads
  openPanes: ReadonlySet<string>
  saving: ReadonlySet<string>
  now: number
  mounted: { current: boolean }
  onRetry: () => void
  moveToDone: (record: SavedThread) => Promise<boolean>
}

const terminalTarget = (tabId: string) => `terminal:${tabId}`
const chatTarget = (sessionId: string) => `chat:${sessionId}`

function openPaneIds(records: ReadonlyMap<string, SavedThread>): Set<string> {
  const panes = new Set<string>()
  for (const [pane, record] of records) {
    panes.add(pane)
    panes.add(record.pane)
  }
  return panes
}

function tabIdOfPane(pane: string): string | null {
  if (pane.startsWith('shell-') || pane.startsWith('launch-')) {
    return pane.slice(pane.indexOf('-') + 1)
  }
  const separator = pane.lastIndexOf(':')
  return separator > 0 ? pane.slice(0, separator) : null
}

/** Stable while a record's key migrates from a provisional pane to its reported session. */
function recordStateKey(record: SavedThread): string {
  return record.chat ? `chat:${record.chat}` : `pane:${record.pane}`
}

function targetKeysOfRecord(record: SavedThread): string[] {
  if (record.chat) {
    return [chatTarget(record.chat)]
  }
  const keys = new Set<string>()
  for (const pane of [record.pane, record.boundPane]) {
    const tabId = pane ? tabIdOfPane(pane) : null
    if (tabId) {
      keys.add(terminalTarget(tabId))
    }
  }
  return [...keys]
}

function openTargets(store: AutoDoneTabsStore): { terminal: Set<string>; chat: Set<string> } {
  const terminal = new Set<string>()
  const chat = new Set<string>()
  for (const [, tabs] of ownWorkspaceEntries(store.tabsByWorktree)) {
    for (const tab of tabs) {
      terminal.add(tab.id)
    }
  }
  for (const [, tabs] of ownWorkspaceEntries(store.activityTabs)) {
    for (const tab of tabs) {
      if (tab.contentType === 'terminal') {
        terminal.add(tab.entityId)
      } else if (tab.contentType === 'agent-session') {
        chat.add(tab.entityId)
      }
    }
  }
  for (const tab of store.structuredTabs) {
    if (isOwnWorkspaceKey(tab.worktreeId)) {
      chat.add(tab.entityId)
    }
  }
  return { terminal, chat }
}

function newlyClosedTargets(
  current: { terminal: ReadonlySet<string>; chat: ReadonlySet<string> },
  prior: { terminal: ReadonlySet<string>; chat: ReadonlySet<string> },
  sentTabs: ReadonlyMap<string, string>
): Set<string> {
  const closed = new Set<string>()
  for (const tabId of prior.terminal) {
    if (!current.terminal.has(tabId) && !sentTabs.has(tabId)) {
      closed.add(terminalTarget(tabId))
    }
  }
  for (const sessionId of prior.chat) {
    if (!current.chat.has(sessionId)) {
      closed.add(chatTarget(sessionId))
    }
  }
  return closed
}

function registerTargets(
  targets: Map<string, TargetState>,
  closedTargets: ReadonlySet<string>,
  candidates: readonly SavedThread[]
) {
  for (const targetKey of closedTargets) {
    if (targets.has(targetKey)) {
      continue
    }
    if (candidates.some((record) => targetKeysOfRecord(record).includes(targetKey))) {
      targets.set(targetKey, { records: new Map() })
    }
  }
}

function ignoreRecord(
  target: TargetState,
  stateKey: string,
  state: RecordState | undefined,
  record: SavedThread
) {
  target.records.set(stateKey, {
    revision: state?.revision ?? choiceRevision(record),
    attempts: state?.attempts ?? 0,
    inFlight: false,
    ignored: true
  })
}

function isThreadOpen(context: ProcessContext, record: SavedThread): boolean {
  return (
    context.opened.visible.has(record.key) ||
    context.openPanes.has(record.pane) ||
    (!!record.boundPane && context.openPanes.has(record.boundPane))
  )
}

function attemptMove(
  context: ProcessContext,
  target: TargetState,
  stateKey: string,
  state: RecordState | undefined,
  record: SavedThread
) {
  if (state?.ignored || state?.inFlight) {
    return
  }
  if (record.done || record.archived || record.pendingClose || isThreadOpen(context, record)) {
    ignoreRecord(target, stateKey, state, record)
    return
  }
  const revision = choiceRevision(record)
  if (state && state.revision !== revision) {
    state.ignored = true
    return
  }
  if (context.saving.has(record.key)) {
    return
  }
  if (state?.nextAttemptAt !== undefined && context.now < state.nextAttemptAt) {
    return
  }
  if (state && state.attempts >= MAX_ATTEMPTS) {
    state.ignored = true
    return
  }
  const next: RecordState = {
    revision,
    attempts: (state?.attempts ?? 0) + 1,
    inFlight: true,
    ignored: false
  }
  target.records.set(stateKey, next)
  const settle = (accepted: boolean) => {
    next.inFlight = false
    if (accepted || next.attempts >= MAX_ATTEMPTS) {
      next.ignored = true
      return
    }
    next.nextAttemptAt = Date.now() + RETRY_DELAY_MS
    if (context.mounted.current) {
      context.onRetry()
    }
  }
  void context
    .moveToDone(record)
    .then(settle)
    .catch((error) => {
      console.warn('Could not move thread to Done', error)
      settle(false)
    })
}

function processClosedRecords(
  context: ProcessContext,
  targets: Map<string, TargetState>,
  closed: readonly SavedThread[],
  seen: Set<string>
) {
  for (const [targetKey, target] of targets) {
    for (const record of closed) {
      if (!targetKeysOfRecord(record).includes(targetKey)) {
        continue
      }
      const stateKey = recordStateKey(record)
      seen.add(`${targetKey}\0${stateKey}`)
      attemptMove(context, target, stateKey, target.records.get(stateKey), record)
    }
  }
}

function nextRetryDeadline(
  targets: Map<string, TargetState>,
  seen: ReadonlySet<string>,
  now: number
): number | undefined {
  let deadline: number | undefined
  for (const [targetKey, target] of targets) {
    for (const [stateKey, state] of target.records) {
      if (
        state.ignored ||
        state.inFlight ||
        state.nextAttemptAt === undefined ||
        state.nextAttemptAt <= now ||
        !seen.has(`${targetKey}\0${stateKey}`)
      ) {
        continue
      }
      deadline =
        deadline === undefined ? state.nextAttemptAt : Math.min(deadline, state.nextAttemptAt)
    }
  }
  return deadline
}

type AutoDoneClosedThreadsArgs = {
  enabled: boolean
  opened: OpenThreads
  closedRecords: ClosedRecords
  store: AutoDoneTabsStore
  sentTabs: ReadonlyMap<string, string>
  ready: boolean
  saving: ReadonlySet<string>
  moveToDone: (record: SavedThread) => Promise<boolean>
}

/** Move threads to Done when their terminal or chat tab actually closes, while the setting is on. */
export function useAutoDoneClosedThreads({
  enabled,
  opened,
  closedRecords,
  store,
  sentTabs,
  ready,
  saving,
  moveToDone
}: AutoDoneClosedThreadsArgs): void {
  const previousTerminal = useRef<ReadonlySet<string> | null>(null)
  const previousChat = useRef<ReadonlySet<string> | null>(null)
  const previousRecords = useRef<ReadonlyMap<string, SavedThread>>(new Map())
  const targets = useRef(new Map<string, TargetState>())
  const mounted = useRef(true)
  const moveToDoneRef = useRef(moveToDone)
  const [retryTick, setRetryTick] = useState(0)
  useEffect(() => {
    moveToDoneRef.current = moveToDone
  }, [moveToDone])
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    const current = openTargets(store)
    const priorTerminal = previousTerminal.current
    const priorChat = previousChat.current
    const priorRecords = previousRecords.current
    previousTerminal.current = current.terminal
    previousChat.current = current.chat
    previousRecords.current = opened.records
    if (!enabled) {
      targets.current = new Map()
      return
    }
    if (!priorTerminal || !priorChat) {
      return
    }
    const closedTargets = newlyClosedTargets(
      current,
      { terminal: priorTerminal, chat: priorChat },
      sentTabs
    )
    if (closedTargets.size === 0 && targets.current.size === 0) {
      return
    }
    const closed = [...closedRecords.values()]
    registerTargets(targets.current, closedTargets, [...priorRecords.values(), ...closed])
    if (!ready || targets.current.size === 0) {
      return
    }
    const now = Date.now()
    const seen = new Set<string>()
    processClosedRecords(
      {
        opened,
        openPanes: openPaneIds(opened.records),
        saving,
        now,
        mounted,
        onRetry: () => setRetryTick((tick) => tick + 1),
        moveToDone: moveToDoneRef.current
      },
      targets.current,
      closed,
      seen
    )
    const nextDeadline = nextRetryDeadline(targets.current, seen, now)
    if (nextDeadline === undefined) {
      return
    }
    const timer = window.setTimeout(
      () => setRetryTick((tick) => tick + 1),
      Math.max(0, nextDeadline - now)
    )
    return () => {
      window.clearTimeout(timer)
    }
  }, [enabled, opened, closedRecords, store, sentTabs, ready, saving, retryTick])
}
