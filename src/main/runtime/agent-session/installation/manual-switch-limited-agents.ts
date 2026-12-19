import { chatWorkerDispatches } from '../../orchestration/workers/turn-stops/chat-worker-error-escalation'
import { chatPaneKeySessionId } from '../../../../shared/agent-session/view/chat-pane-address'
import { loadOrchestrationDbClassIfPresent } from '../../orchestration/db/orchestration-db-class'
import { createChatOrcaSessionIdResolver } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { parseOrcaSessionAddress } from '../../../../shared/agent-session/identity/orca-session-address'
import { sessionIdFromStructuredWorkerIncarnation } from '../../orchestration/terminal-authority/structured-sessions/structured-worker-incarnation'
import { selectedAccountRoom } from './switch-target-hold'
import { basename } from 'node:path'
import type { OrcaRuntimeService as Runtime } from '../../orca-runtime'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import * as limited from '../../../../shared/agent-accounts/usage-limited-switch'
import { deriveAccountQuotaDemand } from '../../../../shared/agent-accounts/next-account-in-order'
import { readPausedAccountIds } from '../../../../shared/settings/paused-accounts'
import * as host from '../../../providers/accounts/host-account-mutation-queue'
import { AGY_HOST_SELECTION } from '../../../antigravity/agy-account-selection'
import * as movePane from '../../session-lifecycle/projection/automatic-pane-move'
import { awaitWithinDeadline } from '../../../../shared/concurrency/promise-timeout-fallback'
import * as limits from '../../terminal/recovery/terminal-usage-limit-detect'
import { isLocalLivePty } from '../../terminal/identity/terminal-pane-account-match'
import { isOwnerFiled } from '../../terminal/records/pty-audience'

type Selection = { provider: limited.SwitchProvider; accountId: string | null }
type Choice = { switchedAt: number; cutIds?: string[] }
const paneId = (key: string) => parsePaneKey(key)?.leafId ?? `pane:${key}`
function workerCheck(runtime: Runtime, listing: boolean) {
  const keys = new Set<string>()
  const root = createChatOrcaSessionIdResolver()
  const db = listing ? runtime.getExistingOrchestrationDb() : null
  const rows = db?.db
    .prepare(`SELECT assignee_pane_key, assignee_handle, assignee_orca_session_id,
    coalesce(d.process_incarnation, w.process_incarnation) AS process_incarnation
    FROM dispatch_contexts d LEFT JOIN worker_terminal_resources w ON w.terminal_handle = d.assignee_handle
    WHERE d.status IN ('pending', 'dispatched')`)
    .all()
  for (const row of rows ?? []) {
    if (row.assignee_pane_key) {
      keys.add(paneId(String(row.assignee_pane_key)))
    }
    const id =
      row.assignee_orca_session_id ??
      parseOrcaSessionAddress(String(row.assignee_handle)) ??
      sessionIdFromStructuredWorkerIncarnation(String(row.process_incarnation))
    if (typeof id === 'string') {
      keys.add(`chat:${id}`)
    }
  }
  return (key: string) => {
    const task = runtime.agentTransitions.latestRow(key)?.orchestration
    if (task && (!task.dispatchStatus || ['pending', 'dispatched'].includes(task.dispatchStatus))) {
      return true
    }
    const chat = chatPaneKeySessionId(key)
    if (listing) {
      return keys.has(paneId(key)) || !!(chat && keys.has(`chat:${root(chat)}`))
    }
    const live = runtime.getExistingOrchestrationDbForReceipts()
    if (!chat || !live) {
      return !!live?.getActiveDispatchForPane(key)
    }
    return !!(
      live.getActiveDispatchForPane(key) ||
      chatWorkerDispatches(chat, live).length ||
      live.db
        .prepare(`SELECT 1 FROM dispatch_contexts WHERE assignee_orca_session_id = ?
        AND status IN ('pending', 'dispatched') LIMIT 1`)
        .get(root(chat))
    )
  }
}
async function stoppedTerminals(
  runtime: Runtime,
  provider: limited.SwitchProvider,
  switchedAt: number,
  current: () => boolean
) {
  const { adapters, paneMover, readCooldowns } = runtime.getAutomaticSwitchRuntime()
  const adapter = adapters.get(provider)!
  const terminal = adapter.terminal!
  const transitions = runtime.agentTransitions
  const idle = movePane.isAgentPaneIdlePhase
  const readHookRow = (key: string) => transitions.latestRow(key)
  const phaseOf = (key: string) => transitions.phaseOf(key)
  const target = terminal.hostAccount()
  const { panes, snapshot } = await paneMover.holders.scan(provider, terminal, target)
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
        paneKey,
        workspaceId: pty.worktreeId,
        title: row.prompt?.trim(),
        source: source ?? null,
        model: row.model,
        group: limit.group,
        eligible,
        cutId: JSON.stringify([paneKey, pty.ptyId, pty.incarnationId, session?.id, at]),
        run: async (selected: () => boolean) => {
          const deadline = Date.now() + movePane.TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS
          const cd = readCooldowns(provider)
          if (limits.isTerminalAccountSpent(adapter, target, cd, Date.now(), limit.group)) {
            return
          }
          const deps = { isSwitchingEnabled: selected, phaseOf, readHookRow }
          const move = await paneMover.movePane(provider, terminal, pane, {
            target,
            deadline,
            selected: true,
            canContinue: selected,
            isCurrent: () =>
              terminal.paneAccount(pane) === source &&
              limits.isTerminalPaneCurrent(deps, idle, terminal, pane, row.stateStartedAt)
          })
          if (move.moved && move.followupAccepted) {
            await awaitWithinDeadline(move.followupAccepted, deadline, Date.now)
          }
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
  const store = runtime.requireStore()
  const settings = store.getSettings()
  const switchedAt = settings.automaticAccountSwitchFloors?.[provider] ?? 0
  const auto = settings.automaticAccountSwitching === true
  const result: limited.LimitedAgentSwitch = {
    switchedAt,
    accountLabel: '',
    agents: [],
    excludedOrchestrationWorkerCount: 0,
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
      (s.automaticAccountSwitching === true) === auto &&
      !blocked
    )
  }
  const { adapters, paneMover } = runtime.getAutomaticSwitchRuntime()
  const adapter = adapters.get(provider)
  const service = runtime.getUsageRateLimits()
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
  if (!auto && current()) {
    await loadOrchestrationDbClassIfPresent(store)
  }
  if (!current()) {
    return result
  }
  const worker = choice && !auto ? workerCheck(runtime, false) : undefined
  const selected = getStructuredAgentSessionHost()?.usageLimitContinue.selected
  const cutIds = choice?.cutIds && new Set(choice.cutIds)
  if (choice) {
    await selected?.enqueue({ provider, switchedAt, current, usable, cutIds, worker })
  }
  const chats = choice ? [] : ((await selected?.list(provider, switchedAt, current)) ?? [])
  if (!current()) {
    return result
  }
  const changed = choice ? new Set<string | null>() : undefined
  const { changedPtys } = paneMover.holders
  const off = changed && runtime.watchPtyChanges((id) => changed.add(id))
  try {
    if (changed) {
      changedPtys.set(provider, changed)
    }
    const panes = await stoppedTerminals(runtime, provider, switchedAt, current)
    if (!current()) {
      return result
    }
    if (choice) {
      for (const pane of panes) {
        if (!current()) {
          break
        }
        const allowed = () => usable(pane.source, pane.model, pane.group) && !worker?.(pane.paneKey)
        if (pane.eligible && (!cutIds || cutIds.has(pane.cutId))) {
          await pane.run(allowed)
        }
      }
      return { ...result, action: 'continue' }
    }
    const isWorker = workerCheck(runtime, true)
    const label = (id: string) => AGY_HOST_SELECTION.label(id)
    const names = limited.limitedAgentLabels(provider, settings, store, label, basename)
    result.accountLabel = names.account(accountId)
    for (const item of [...chats, ...panes]) {
      const { id, paneKey, workspaceId, source, model, cutId } = item
      if (source === accountId) {
        continue
      }
      if (isWorker(paneKey)) {
        result.excludedOrchestrationWorkerCount++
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
    if (changed && changedPtys.get(provider) === changed) {
      changedPtys.delete(provider)
    }
    changed?.add(null)
  }
}

export function watchManualAccountSwitches(runtime: Runtime, store: RuntimeStore | null) {
  if (!store) {
    return
  }
  host.manualHostSelections.set(store, (provider, accountId) => {
    const settings = store.getSettings()
    const switchedAt = settings.automaticAccountSwitchFloors?.[provider]
    if (settings.automaticAccountSwitching && switchedAt) {
      void usageLimitedAgents(runtime, { provider, accountId }, { switchedAt }).catch((error) =>
        console.warn('[accounts] Could not continue stopped agents', error)
      )
    }
  })
}
