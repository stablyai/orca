import { paneFailure } from './manual-switch-progress'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS as timeout } from '../../session-lifecycle/projection/automatic-pane-move'
import { inspectManualPaneMove } from '../../session-lifecycle/projection/manual-pane-move'
import { discoverChats, quotaCheck } from './manual-switch-chats'
import type { Batch, Pick } from './manual-switch-selection'

const prefix = 'pane:'
const isPane = (id: string) => id.startsWith(prefix)

export async function discoverSessions(pick: Pick, batch: Batch, counted?: Map<string, string>) {
  const chats = counted && new Map([...counted].filter(([id]) => !isPane(id)))
  await discoverChats(pick, batch, chats)
  batch.counts = (keys) => ({ terminalCount: [...keys.keys()].filter(isPane).length })
  if (!pick.repeat && pick.current()) {
    const panes = counted && [...counted.keys()].filter(isPane).map((id) => id.slice(prefix.length))
    await discoverPanes(pick, batch, panes)
  }
}

export async function discoverPanes(pick: Pick, batch: Batch, counted?: string[]) {
  const { runtime, adapter, route: target, provider, current } = pick
  const terminal = adapter?.terminal
  if (!terminal?.resumes || !terminal.paneForKey || counted?.length === 0) {
    return
  }
  const { paneMover: mover } = runtime.getAutomaticSwitchRuntime()
  const scan = async () => {
    const changed = new Set<string | null>()
    const off = runtime.watchPtyChanges((id) => changed.add(id))
    batch.release = () => {
      off()
      changed.add(null)
    }
    const pending = mover.holders.scan(provider, terminal, target, changed)
    const found = await withTimeout(pending, timeout, undefined)
    if (!found) {
      batch.release()
      batch.release = undefined
    }
    return found
  }
  let inventory: ReturnType<typeof scan> | undefined
  const read = () =>
    (inventory ??= scan().then((found) => (!found && counted && current() ? scan() : found)))
  batch.prepare = (id) => (isPane(id) ? read() : undefined)
  const keys = counted ?? (await read())?.panes.map((pane) => pane.paneKey)
  if (!keys) {
    throw new Error('Cannot verify terminal session holders')
  }
  const limited = (key: string) => {
    const row = runtime.agentTransitions.latestRow(key)
    return !!row && !!terminal.limit?.(row, Date.now())
  }
  const chatsRunning = batch.running
  batch.running = (ids) =>
    chatsRunning?.(ids) || keys.some((key) => ids.has(prefix + key) && !limited(key))
  const chatStayed = batch.stayed
  batch.stayed = (id) => {
    if (!isPane(id)) {
      return chatStayed?.(id) !== false
    }
    const pane = terminal.paneForKey?.(id.slice(prefix.length))
    return !!pane?.session && terminal.paneAccount(pane) !== target
  }
  let room: ReturnType<typeof quotaCheck> | undefined
  const inspect = async (paneKey: string, starting?: boolean) => {
    const holders = (await read())?.snapshot
    if (!holders || !current()) {
      return
    }
    const pane = terminal.paneForKey?.(paneKey)
    const row = runtime.agentTransitions.latestRow(paneKey)
    const excluded = row?.structuredHost || row?.providerSessionOnly
    if (!pane?.session || pane.agent !== provider || excluded) {
      return
    }
    const { session, pty } = pane
    const identity = (source: string | null, dispatchId: string | null) => {
      const db = runtime.parts.orchestration.openedDb
      const generation =
        dispatchId && db?.dispatches.getDispatchContextById(dispatchId)?.consumer_generation
      const origin = [session.id, pty.ptyId, pty.worktreeId, pty.incarnationId]
      return JSON.stringify([...origin, source, dispatchId, generation])
    }
    if (limited(paneKey)) {
      if (pick.auto && !starting) {
        return
      }
      const { stoppedTerminals } = await import('./manual-switch-limited-agents')
      const [cut] = stoppedTerminals(runtime, provider, Date.now(), current, {
        panes: [pane],
        snapshot: holders
      })
      if (!cut?.eligible) {
        return
      }
      const key = identity(cut.source, cut.dispatchId)
      if (pick.auto) {
        const run = async () => {
          runtime.reconcileHydratedTerminalLimit(paneKey)
          const pending =
            row && runtime.terminalUsageLimit.awaitLimitSwitch(paneKey, row.stateStartedAt)
          const result = pending && (await withTimeout(pending, timeout, undefined))
          if (!result || (result.outcome === 'unmoved' && result.mayContinue)) {
            return 'unconfirmed'
          }
          if (result.outcome === 'superseded') {
            return 'changed'
          }
          return result.outcome === 'moved' && result.continued ? undefined : 'failed'
        }
        return { key, live: false, run }
      }
      const usable = await (room ??= quotaCheck(pick))
      const allowed = () => !!usable && usable(cut.source, cut.model, cut.group)
      return allowed() ? { key, live: false, run: () => cut.run(allowed, 'confirmed') } : undefined
    }
    const move = await inspectManualPaneMove({
      runtime,
      mover,
      terminal,
      pane,
      holders,
      target,
      deadline: Date.now() + timeout,
      isCurrent: () => (starting ? pick.running() : current()) && !limited(paneKey)
    })
    if ('reason' in move) {
      return
    }
    const run = async () => {
      const result = await move.move()
      if (result.prompt === 'unconfirmed') {
        return 'unconfirmed'
      }
      // A later pick can be the reason, but this terminal's work was already interrupted.
      if (result.stage === 'stopped' || result.prompt === 'refused') {
        return 'failed'
      }
      if (result.stage !== 'moved' || result.keptOldAccount || result.reason) {
        return paneFailure(result.reason)
      }
      return undefined
    }
    return { key: identity(move.source, move.dispatchId), live: true, run }
  }
  for (const key of keys) {
    batch.rows.set(prefix + key, (starting) => inspect(key, starting))
  }
}
