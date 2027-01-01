import { paneFailure, type Reason } from './manual-switch-progress'
import { discoverSessions } from './manual-switch-panes'
import type { scanAutomaticPaneHolders } from '../../session-lifecycle/projection/automatic-pane-holders'
import { watchSelectionReceipts } from './manual-switch-offer'
import { isAutomaticSwitchingOn } from '#shared/settings/automatic-account-switching'
import { presenceReportId } from '../../orchestration/workers/turn-stops/worker-turn-stop-report'
import { chatWorkerDispatches } from '../../orchestration/workers/turn-stops/chat-worker-error-escalation'
import { loadOrchestrationDbClassIfPresent } from '../../orchestration/db/orchestration-db-class'
import { selectedAccountRoom } from './switch-target-hold'
import { basename } from 'node:path'
import type { OrcaRuntimeService as Runtime } from '../../orca-runtime'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import * as limited from '#shared/agent-accounts/usage-limited-switch'
import { deriveAccountQuotaDemand } from '#shared/agent-accounts/next-account-in-order'
import { readPausedAccountIds } from '#shared/settings/paused-accounts'
import * as host from '../../../providers/accounts/host-account-mutation-queue'
import { AGY_HOST_SELECTION } from '../../../antigravity/accounts/agy-account-selection'
import * as movePane from '../../session-lifecycle/projection/automatic-pane-move'
import { awaitWithinDeadline } from '#shared/concurrency/promise-timeout-fallback'
import * as limits from '../../terminal/recovery/terminal-usage-limit-detect'
import { isLocalLivePty } from '../../terminal/identity/terminal-pane-account-match'
import { isOwnerFiled } from '../../terminal/records/pty-audience'
import { movePickedPane } from '../../terminal/launch/claude-kept-pane'

type Selection = { provider: limited.SwitchProvider; accountId: string | null }
type Choice = { switchedAt: number; cutIds?: string[] }
export function stoppedTerminals(
  runtime: Runtime,
  provider: limited.SwitchProvider,
  switchedAt: number,
  current: () => boolean,
  inventory: Awaited<ReturnType<typeof scanAutomaticPaneHolders>>
) {
  const { adapters, paneMover, readCooldowns } =
    runtime.parts.usageLimits.getAutomaticSwitchRuntime()
  const adapter = adapters.get(provider)!
  const terminal = adapter.terminal!
  const { orchestration } = runtime.parts
  const transitions = runtime.parts.agents.agentTransitions
  const idle = movePane.isAgentPaneIdlePhase
  const readHookRow = (key: string) => transitions.latestRow(key)
  const phaseOf = (key: string) => transitions.phaseOf(key)
  const { panes, snapshot } = inventory
  const target = snapshot.target
  return (current() ? panes : []).flatMap((pane) => {
    const { paneKey, pty, session } = pane
    const row = readHookRow(paneKey)
    if (
      !row ||
      row.agentType !== provider ||
      row.structuredHost ||
      row.providerSessionOnly ||
      row.mainAgent?.outcome !== 'failure' ||
      row.turnEndDisposition === 'ambiguous' ||
      !idle(phaseOf(paneKey)) ||
      !isOwnerFiled(pty.worktreeId)
    ) {
      return []
    }
    const at = row.mainAgent.stateStartedAt ?? row.stateStartedAt
    const limit = terminal.limit?.(row, Date.now())
    if (!limit || limit.cause === 'prediction-denied' || at > switchedAt) {
      return []
    }
    const worker = runtime.parts.recovery.capturePaneRestartWorker(pane)
    if (!worker.eligible()) {
      return []
    }
    const db = orchestration.openedDb
    const dispatch = worker.dispatchId && db?.dispatches.getDispatchContextById(worker.dispatchId)
    const source = terminal.paneAccount(pane)
    const eligible =
      isLocalLivePty(pty) &&
      terminal.resumes &&
      !pane.cannotFollow &&
      !!session?.id &&
      snapshot.holders.get(session.id) === 1 &&
      (!row.providerSession || row.providerSession.id === session.id) &&
      source !== undefined &&
      source !== target
    return [
      {
        id: paneKey,
        dispatchId: worker.dispatchId,
        workspaceId: pty.worktreeId,
        title: row.prompt?.trim(),
        source: source ?? null,
        model: row.model,
        group: limit.group,
        eligible,
        cutId: JSON.stringify([
          paneKey,
          pty.ptyId,
          pty.incarnationId,
          session?.id,
          at,
          worker.dispatchId,
          dispatch && dispatch.consumer_generation
        ]),
        run: async (selected: () => boolean, moveAll?: 'confirmed') => {
          const now = Date.now()
          const deadline = now + movePane.TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS
          const cd = readCooldowns(provider, now)
          const spent = limits.isTerminalAccountSpent(adapter, target, cd, now, limit.group)
          if (db?.isClosed || spent) {
            return 'changed'
          }
          const stops = runtime.parts.workers.terminalWorkerTurnStops
          const prior =
            dispatch && db
              ? stops.pendingReportGeneration(
                  db,
                  dispatch.id,
                  `${dispatch.process_incarnation}:${row.stateStartedAt}`
                )
              : undefined
          const deps = { isSwitchingEnabled: selected, phaseOf, readHookRow }
          const start = () =>
            paneMover.movePane(provider, terminal, pane, {
              target,
              deadline,
              worker,
              selected: true,
              discardUnsentText: moveAll === 'confirmed',
              canContinue: selected,
              isCurrent: () =>
                terminal.paneAccount(pane) === source &&
                limits.isTerminalPaneCurrent(deps, idle, terminal, pane, row.stateStartedAt)
            })
          const move = await (provider === 'claude' && session
            ? movePickedPane(paneKey, { sessionId: session.id, accountId: target }, start)
            : start())
          const rebound = dispatch && worker.stopStarted && (await worker.workerBound)
          let failure: Reason = move.moved ? 'stopped' : paneFailure(move.reason)
          if (move.moved && move.followupAccepted) {
            const until = rebound
              ? Date.now() + movePane.TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS
              : deadline
            const accepted = await awaitWithinDeadline(move.followupAccepted, until, Date.now)
            if (accepted.ok && accepted.value) {
              return undefined
            }
            failure = accepted.ok ? 'stopped' : 'unconfirmed'
          }
          if (dispatch && rebound && db && !db.isClosed && db === orchestration.openedDb) {
            // Rebinding can release this limit's pending report before the prompt settles.
            const report = prior === undefined ? null : presenceReportId(dispatch.id, prior)
            if (!report || !db.inbox.getMessageById(report)) {
              await stops.reportFailedContinuation(row, dispatch)
            }
          }
          return failure
        }
      }
    ]
  })
}

export async function usageLimitedAgents(
  runtime: Runtime,
  selection: Selection,
  choice?: Choice
): Promise<limited.LimitedAgentSwitch> {
  const { provider, accountId } = selection
  const store = runtime.parts.host.requireStore()
  const settings = store.getSettings()
  const switchedAt = settings.automaticAccountSwitchFloors?.[provider] ?? 0
  const auto = isAutomaticSwitchingOn(settings, provider)
  const result: limited.LimitedAgentSwitch = {
    switchedAt,
    accountLabel: '',
    agents: [],
    action: 'none'
  }
  if (!choice && auto) {
    return { ...result, action: 'continue' }
  }
  let paused: typeof settings.pausedAccounts
  let blocked = false
  const current = () => {
    const s = store.getSettings()
    if (paused !== s.pausedAccounts) {
      paused = s.pausedAccounts
      blocked = !!accountId && readPausedAccountIds(s, provider).has(accountId)
    }
    return (
      switchedAt > 0 &&
      switchedAt === s.automaticAccountSwitchFloors?.[provider] &&
      (provider === 'antigravity'
        ? AGY_HOST_SELECTION.target()
        : host.hostSelectionId(provider, s)) === accountId &&
      isAutomaticSwitchingOn(s, provider) === auto &&
      !blocked
    )
  }
  const { adapters, paneMover } = runtime.parts.usageLimits.getAutomaticSwitchRuntime()
  const adapter = adapters.get(provider)
  const service = runtime.parts.host.accounts.usageRateLimits()
  const stale = choice && (choice.switchedAt !== switchedAt || auto === !!choice.cutIds)
  if (stale || !current() || !adapter?.terminal || !service) {
    return result
  }
  const hasRoom = await selectedAccountRoom(service, selection, current, adapter.targetHold)
  const usable = (source: string | null, model?: string, group?: string) => {
    const demand = deriveAccountQuotaDemand({ provider, model, group })
    const now = Date.now()
    return (
      source !== accountId &&
      current() &&
      adapter.terminal?.resumes === true &&
      adapter.targetHold?.(accountId, demand, now) === undefined &&
      hasRoom(demand, now)
    )
  }
  if (!current()) {
    return result
  }
  if (!runtime.parts.orchestration.openedDb) {
    await loadOrchestrationDbClassIfPresent({})
    runtime.parts.orchestration.getExistingOrchestrationDbForReceipts()
  }
  const assignment = (id: string) => {
    const db = runtime.parts.orchestration.openedDb
    return db
      ? chatWorkerDispatches(id, db).map(({ dispatch }) => [
          dispatch.id,
          dispatch.consumer_generation,
          dispatch.capability_revoked_at
        ])
      : []
  }
  const selected = getStructuredAgentSessionHost()?.usageLimitContinue.selected
  const cutIds = choice?.cutIds && new Set(choice.cutIds)
  if (choice) {
    await selected?.enqueue({ provider, switchedAt, current, usable, cutIds, assignment })
  }
  const chats = choice
    ? []
    : ((await selected?.list(provider, switchedAt, current, assignment)) ?? [])
  if (!current()) {
    return result
  }
  const changed = choice ? new Set<string | null>() : undefined
  const off = changed && runtime.parts.records.watchPtyChanges((id) => changed.add(id))
  try {
    const terminal = adapter.terminal
    const target = terminal.hostAccount()
    const inventory = await paneMover.holders.scan(provider, terminal, target, changed)
    const panes = stoppedTerminals(runtime, provider, switchedAt, current, inventory)
    if (!current()) {
      return result
    }
    if (choice) {
      for (const pane of panes) {
        if (!current()) {
          break
        }
        const allowed = () => usable(pane.source, pane.model, pane.group)
        if (pane.eligible && (!cutIds || cutIds.has(pane.cutId))) {
          await pane.run(allowed)
        }
      }
      return { ...result, action: 'continue' }
    }
    const label = (id: string) => AGY_HOST_SELECTION.label(id)
    const names = limited.limitedAgentLabels(provider, settings, store, label, basename)
    result.accountLabel = names.account(accountId)
    for (const item of [...chats, ...panes]) {
      const { id, workspaceId, source, model, cutId } = item
      if (source === accountId) {
        continue
      }
      result.agents.push({
        id,
        provider,
        workspaceId,
        cutId,
        spentAccountLabel: names.account(source),
        spentAccountId: source,
        workspaceName: names.workspace(workspaceId),
        title: item.title || names.bots.get(workspaceId) || adapter.label,
        eligible: item.eligible && usable(source, model, item.group)
      })
    }
    names.disambiguate(result.agents)
    result.action = result.agents.some((a) => a.eligible) ? 'offer' : 'none'
    return result
  } finally {
    off?.()
    changed?.add(null)
  }
}

export function watchManualAccountSwitches(runtime: Runtime, store: RuntimeStore | null) {
  if (!store) {
    return
  }
  watchSelectionReceipts(runtime, store, discoverSessions)
  host.manualHostSelections.set(store, (provider, accountId) => {
    const settings = store.getSettings()
    const switchedAt = settings.automaticAccountSwitchFloors?.[provider]
    if (!isAutomaticSwitchingOn(settings, provider) || !switchedAt) {
      return undefined
    }
    return usageLimitedAgents(runtime, { provider, accountId }, { switchedAt }).catch((error) =>
      console.warn('[accounts] Could not continue stopped agents', error)
    )
  })
}
