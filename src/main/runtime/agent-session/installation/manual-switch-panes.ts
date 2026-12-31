import { isAgentStatusHooksEnabledForAgent } from '#shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { readAgentPaneForeground } from '../../session-lifecycle/projection/agent-pane-foreground-read'
import { isLocalLivePty } from '../../terminal/identity/terminal-pane-account-match'
import { paneMoveFailure } from './manual-switch-progress'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import {
  isAgentPaneIdlePhase,
  TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS as timeout,
  type AutomaticPaneMover
} from '../../session-lifecycle/projection/automatic-pane-move'
import { inspectManualPaneMove } from '../../session-lifecycle/projection/manual-pane-move'
import { discoverChats, quotaCheck } from './manual-switch-chats'
import type { Batch, Pick } from './manual-switch-selection'
import { discoverWaitingPanes, isWaitingPane } from './manual-switch-waiting-panes'

const prefix = 'pane:'
const isPane = (id: string) => id.startsWith(prefix)

export async function discoverSessions(pick: Pick, batch: Batch, counted?: Map<string, string>) {
  const chats = counted && new Map([...counted].filter(([id]) => !isPane(id) && !isWaitingPane(id)))
  await discoverChats(pick, batch, chats)
  if (batch.pressed) {
    return
  }
  batch.counts = (keys) => ({ terminalCount: [...keys.keys()].filter(isPane).length })
  if (pick.current()) {
    const panes = counted && [...counted.keys()].filter(isPane).map((id) => id.slice(prefix.length))
    await discoverPanes(pick, batch, panes)
    discoverWaitingPanes(pick, batch, counted && [...counted.keys()].filter(isWaitingPane))
  }
}

export async function discoverPanes(pick: Pick, batch: Batch, counted?: string[]) {
  const { runtime, adapter, route: target, provider, current } = pick
  const terminal = adapter?.terminal
  if (!terminal?.resumes || !terminal.paneForKey || counted?.length === 0) {
    return
  }
  const { paneMover: mover } = runtime.parts.usageLimits.getAutomaticSwitchRuntime()
  const scan = async () => {
    const changed = new Set<string | null>()
    const off = runtime.parts.records.watchPtyChanges((id) => changed.add(id))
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
    const row = runtime.parts.agents.agentTransitions.latestRow(key)
    return !!row && !!terminal.limit?.(row, Date.now())
  }
  batch.running = (ids) => keys.some((key) => ids.has(prefix + key) && !limited(key))
  const conversations = new Set<string>()
  const chatStayed = batch.stayed
  batch.stayed = (id) => {
    if (!isPane(id)) {
      return isWaitingPane(id) ? !!counted : chatStayed?.(id) === true
    }
    const paneKey = id.slice(prefix.length)
    const pane = terminal.paneForKey?.(paneKey)
    const row = runtime.parts.agents.agentTransitions.latestRow(paneKey)
    return (
      (counted !== undefined || conversations.has(paneKey)) &&
      pane?.agent === provider &&
      pane.cannotFollowReason !== 'shared_session' &&
      !row?.structuredHost &&
      !row?.providerSessionOnly &&
      row?.executionHost !== 'shared' &&
      terminal.paneAccount(pane) !== target
    )
  }
  let room: ReturnType<typeof quotaCheck> | undefined
  const inspect = async (paneKey: string, starting?: boolean) => {
    const holders = (await read())?.snapshot
    if (!holders || !current()) {
      return
    }
    const pane = terminal.paneForKey?.(paneKey)
    const row = runtime.parts.agents.agentTransitions.latestRow(paneKey)
    const excluded =
      row?.structuredHost ||
      row?.providerSessionOnly ||
      (provider === 'claude' && row?.executionHost === 'shared')
    if (!pane || pane.agent !== provider || excluded) {
      return
    }
    if (!pane.session) {
      const { pty } = pane
      // Without hooks we can report a submitted conversation, but cannot safely resume it.
      if (
        !counted &&
        provider === 'claude' &&
        pty.launchAgent === 'claude' &&
        isLocalLivePty(pty) &&
        !isAgentStatusHooksEnabledForAgent(
          runtime.parts.host.requireStore().getSettings(),
          'claude'
        ) &&
        runtime.parts.records.terminalRunFacts.hasSubmittedText(pty.ptyId, pty.incarnationId) &&
        (await readAgentPaneForeground(
          runtime.parts.ptyHost.ptyController,
          pty.ptyId,
          'claude'
        )) === true &&
        terminal.paneForKey?.(paneKey)?.pty.incarnationId === pty.incarnationId
      ) {
        conversations.add(paneKey)
      }
      return
    }
    const { session, pty } = pane
    const remember = async () => {
      if (
        !counted &&
        provider === 'claude' &&
        session.id &&
        !pty.isWsl &&
        !pty.wslDistro &&
        terminal.paneAccount(pane) !== target &&
        (await terminal.paneStillMoves?.(pane)) === true
      ) {
        conversations.add(paneKey)
      }
    }
    const identity = (source: string | null, dispatchId: string | null) => {
      const db = runtime.parts.orchestration.openedDb
      const generation =
        dispatchId && db?.dispatches.getDispatchContextById(dispatchId)?.consumer_generation
      const origin = [session.id, pty.ptyId, pty.worktreeId, pty.incarnationId]
      return JSON.stringify([...origin, source, dispatchId, generation])
    }
    if (limited(paneKey)) {
      const auto = provider !== 'claude' && pick.auto
      if (auto && !starting) {
        return
      }
      const { stoppedTerminals } = await import('./manual-switch-limited-agents')
      const [cut] = stoppedTerminals(runtime, provider, Date.now(), current, {
        panes: [pane],
        snapshot: holders
      })
      if (!cut?.eligible) {
        await remember()
        return
      }
      const key = identity(cut.source, cut.dispatchId)
      if (auto) {
        const run = async () => {
          runtime.parts.usageLimits.reconcileHydratedTerminalLimit(paneKey)
          const pending =
            row &&
            runtime.parts.usageLimits.terminalUsageLimit.awaitLimitSwitch(
              paneKey,
              row.stateStartedAt
            )
          const result = pending && (await withTimeout(pending, timeout, undefined))
          if (!result || (result.outcome === 'unmoved' && result.mayContinue)) {
            return 'unconfirmed'
          }
          if (result.outcome === 'superseded') {
            return 'changed'
          }
          if (result.outcome !== 'moved') {
            return 'not-moved'
          }
          return result.continued ? undefined : 'stopped'
        }
        return { key, live: false, run }
      }
      const usable = await (room ??= quotaCheck(pick, starting))
      const allowed = () => !!usable && usable(cut.source, cut.model, cut.group)
      return allowed() ? { key, live: false, run: () => cut.run(allowed, 'confirmed') } : undefined
    }
    const { agentTransitions } = runtime.parts.agents
    const turn = () => agentTransitions.latestRow(paneKey)?.turnStartedAt?.toString()
    const atWork = () =>
      mover.phaseOf(paneKey) === 'working' ||
      !!agentTransitions.latestRow(paneKey)?.subagents?.some(({ state }) => state === 'working')
    const offered = starting ? batch.asked?.get(prefix + paneKey) : turn()
    const move = await inspectManualPaneMove({
      runtime,
      mover,
      terminal,
      pane,
      holders,
      target,
      deadline: Date.now() + timeout,
      mayInterrupt: () =>
        !starting || (!!offered && turn() === offered && (batch.warned || !atWork())),
      isCurrent: () => (starting ? pick.running() : current()) && !limited(paneKey)
    })
    if ('reason' in move) {
      if (starting && move.reason === 'turn_started') {
        return { key: '', live: true, wait: () => turnEnded(runtime, mover, paneKey) }
      }
      if (
        !['unknown_session', 'foreground_unverified', 'not_local', 'shared_session'].includes(
          move.reason
        )
      ) {
        await remember()
      }
      return
    }
    const run = async () => paneMoveFailure(await move.move())
    const key = identity(move.source, move.dispatchId)
    const interrupts = move.busy ? offered : undefined
    return { key, live: true, working: !!interrupts && atWork(), turn: interrupts, run }
  }
  for (const key of keys) {
    batch.rows.set(prefix + key, (starting) => inspect(key, starting))
  }
}

/** Work begun after the question finishes before its terminal moves. */
function turnEnded(runtime: Pick['runtime'], mover: AutomaticPaneMover, paneKey: string) {
  const { promise, resolve } = Promise.withResolvers<void>()
  const check = () => {
    if (isAgentPaneIdlePhase(mover.phaseOf(paneKey))) {
      off()
      resolve()
    }
  }
  const off = runtime.parts.agents.agentTransitions.subscribe(
    (change) => change.paneKey === paneKey && check()
  )
  check()
  return promise
}
