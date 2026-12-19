import { chatPaneKeySessionId } from '../../../../shared/agent-session/view/chat-pane-address'
import { chatWorkerDispatches } from '../../orchestration/workers/turn-stops/chat-worker-error-escalation'
import { selectedAccountRoom } from './switch-target-hold'
import { basename } from 'node:path'
import type { OrcaRuntimeService as Runtime } from '../../orca-runtime'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  usageLimitedSwitch,
  limitedAgentLabels,
  type SwitchProvider,
  type LimitedAgentSwitch
} from '../../../../shared/agent-accounts/usage-limited-switch'
import { deriveAccountQuotaDemand } from '../../../../shared/agent-accounts/next-account-in-order'
import { readPausedAccountIds } from '../../../../shared/settings/paused-accounts'
import {
  hostSelectionId,
  manualHostSelections
} from '../../../providers/accounts/host-account-mutation-queue'
import { AGY_HOST_SELECTION } from '../../../antigravity/agy-account-selection'
import {
  isAgentPaneIdlePhase,
  TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS
} from '../../session-lifecycle/projection/automatic-pane-move'
import { moveLimitedTerminalPane } from '../../terminal/recovery/terminal-usage-limit-onward'
import { isTerminalPaneCurrent } from '../../terminal/recovery/terminal-usage-limit-detect'
import { isLocalLivePty } from '../../terminal/identity/terminal-pane-account-match'
import { isOwnerFiled } from '../../terminal/records/pty-audience'

type Selection = { provider: SwitchProvider; accountId: string | null }
type Choice = { switchedAt: number; cutIds?: string[] }
type Settings = ReturnType<RuntimeStore['getSettings']>

function active(provider: SwitchProvider, s: Settings) {
  return provider === 'antigravity' ? AGY_HOST_SELECTION.target() : hostSelectionId(provider, s)
}

async function stoppedTerminals(runtime: Runtime, provider: SwitchProvider, switchedAt: number) {
  const { adapters, paneMover, readCooldowns } = runtime.getAutomaticSwitchRuntime()
  const adapter = adapters.get(provider)
  const terminal = adapter?.terminal
  if (!adapter || !terminal) {
    return []
  }
  const transitions = runtime.agentTransitions
  const readHookRow = (key: string) => transitions.latestRow(key)
  const phaseOf = (key: string) => transitions.phaseOf(key)
  const { panes, snapshot } = await paneMover.holders.scan(
    provider,
    terminal,
    terminal.hostAccount()
  )
  return panes.flatMap((pane) => {
    const { paneKey, pty, session } = pane
    const row = readHookRow(paneKey)
    if (
      !row ||
      row.agentType !== provider ||
      row.structuredHost ||
      row.providerSessionOnly ||
      row.mainAgent?.outcome !== 'failure' ||
      row.turnEndDisposition === 'ambiguous' ||
      !isAgentPaneIdlePhase(phaseOf(paneKey)) ||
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
      source !== terminal.hostAccount()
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
          if (!eligible || source === undefined) {
            return
          }
          await moveLimitedTerminalPane({
            adapter,
            pane,
            account: source,
            limit,
            mover: paneMover,
            selected: true,
            deps: { now: Date.now, readCooldowns },
            deadline: Date.now() + TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS,
            canContinue: selected,
            isCurrent: () =>
              isTerminalPaneCurrent(
                { isSwitchingEnabled: selected, phaseOf, readHookRow },
                isAgentPaneIdlePhase,
                terminal,
                pane,
                row.stateStartedAt
              )
          })
        }
      }
    ]
  })
}

export async function usageLimitedAgents(
  runtime: Runtime,
  selection: Selection,
  choice?: Choice
): Promise<LimitedAgentSwitch> {
  const { provider, accountId } = selection
  const store = runtime.requireStore()
  const settings = store.getSettings()
  const switchedAt = settings.automaticAccountSwitchFloors?.[provider] ?? 0
  const auto = settings.automaticAccountSwitching === true
  const result: LimitedAgentSwitch = {
    switchedAt,
    accountLabel: '',
    agents: [],
    excludedOrchestrationWorkerCount: 0,
    action: 'none'
  }
  if (!choice && auto) {
    return { ...result, action: 'continue' }
  }
  let paused = settings.pausedAccounts
  let blocked = !!accountId && readPausedAccountIds(settings, provider).has(accountId)
  const current = () => {
    const s = store.getSettings()
    if (paused !== s.pausedAccounts) {
      paused = s.pausedAccounts
      blocked = !!accountId && readPausedAccountIds(s, provider).has(accountId)
    }
    return (
      switchedAt > 0 &&
      switchedAt === s.automaticAccountSwitchFloors?.[provider] &&
      active(provider, s) === accountId &&
      (s.automaticAccountSwitching === true) === auto &&
      !blocked
    )
  }
  if (
    !current() ||
    (choice && (choice.switchedAt !== switchedAt || auto !== (choice.cutIds === undefined)))
  ) {
    return result
  }
  const adapter = runtime.getAutomaticSwitchRuntime().adapters.get(provider)
  const service = runtime.getUsageRateLimits()
  if (!adapter?.terminal || !service) {
    return result
  }
  const hasRoom = await selectedAccountRoom(service, provider, accountId, current)
  if (!current()) {
    return result
  }
  const worker = (key: string) => {
    if (auto) {
      return false
    }
    const db = runtime.getExistingOrchestrationDb()
    const task = runtime.agentTransitions.latestRow(key)?.orchestration
    const session = chatPaneKeySessionId(key)
    return (
      !!db?.getActiveDispatchForPane(key) ||
      !!(session && db && chatWorkerDispatches(session, db).length) ||
      (!!task &&
        (!task.dispatchStatus ||
          task.dispatchStatus === 'pending' ||
          task.dispatchStatus === 'dispatched'))
    )
  }
  const usable = (key: string, source: string | null, model?: string, group?: string) => {
    const demand = deriveAccountQuotaDemand({ provider, model, group })
    const now = Date.now()
    return (
      source !== accountId &&
      current() &&
      !worker(key) &&
      adapter.terminal?.resumes === true &&
      adapter.targetHold?.(accountId, demand, now) === undefined &&
      hasRoom(demand, now)
    )
  }
  const selected = getStructuredAgentSessionHost()?.usageLimitContinue.selected
  const cutIds = choice?.cutIds && new Set(choice.cutIds)
  if (choice) {
    await selected?.enqueue({ provider, switchedAt, current, usable, cutIds })
  }
  const chats = choice ? [] : ((await selected?.list(provider, switchedAt, current)) ?? [])
  if (!current()) {
    return result
  }
  const changed = choice ? new Set<string | null>() : undefined
  const { changedPtys } = runtime.getAutomaticSwitchRuntime().paneMover.holders
  const off = changed && runtime.watchPtyChanges((id) => changed.add(id))
  try {
    if (changed) {
      changedPtys.set(provider, changed)
    }
    const panes = await stoppedTerminals(runtime, provider, switchedAt)
    if (!current()) {
      return result
    }
    if (choice) {
      for (const pane of panes) {
        const allowed = () => usable(pane.paneKey, pane.source, pane.model, pane.group)
        if (pane.eligible && (!cutIds || cutIds.has(pane.cutId)) && allowed()) {
          await pane.run(allowed)
        }
      }
      return { ...result, action: 'continue' }
    }
    const names = limitedAgentLabels(
      provider,
      settings,
      store,
      (id) => AGY_HOST_SELECTION.label(id),
      basename
    )
    result.accountLabel = names.account(accountId)
    for (const item of [...chats, ...panes]) {
      const { id, paneKey, workspaceId, source, model, cutId } = item
      if (source === accountId) {
        continue
      }
      if (worker(paneKey)) {
        result.excludedOrchestrationWorkerCount++
        continue
      }
      const spentAccountLabel = names.account(source)
      result.agents.push({
        id,
        provider,
        workspaceId,
        cutId,
        spentAccountLabel,
        spentAccountId: source,
        workspaceName: names.workspace(workspaceId),
        title: item.title || names.bots.get(workspaceId) || adapter.label,
        eligible: item.eligible && usable(paneKey, source, model, item.group)
      })
    }
    names.disambiguate(result.agents)
    const stoppedCount = result.agents.filter((a) => a.eligible).length
    result.action = usageLimitedSwitch({
      autoSwitchEnabled: auto,
      targetAccountUsable: stoppedCount > 0,
      stoppedCount
    })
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
  manualHostSelections.set(store, (provider, accountId) => {
    const settings = store.getSettings()
    const switchedAt = settings.automaticAccountSwitchFloors?.[provider]
    if (settings.automaticAccountSwitching && switchedAt) {
      void usageLimitedAgents(runtime, { provider, accountId }, { switchedAt }).catch((error) =>
        console.warn('[accounts] Could not continue stopped agents', error)
      )
    }
  })
}
