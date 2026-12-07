import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { findTerminalHandleTarget } from '@/components/terminal-pane/links/handles/terminal-handle-links'
import { activateTabAndFocusPane } from '@/lib/workspace/tabs/activate-tab-and-focus-pane'
import { activateTerminalTabOnOwner } from '@/lib/workspace/tabs/terminal-tab-owner-activation'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { refreshWebRuntimeSessionTabsSnapshot } from '@/runtime/web-session-tabs-sync/inventory/web-runtime-session-snapshot'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import type { BotTerminalReference } from '../../../../../shared/bots/bot-terminal-references'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type {
  RuntimeTerminalFocus,
  RuntimeTerminalShow
} from '../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import {
  checkLocalDesktopTerminalTarget,
  matchesLocalDesktopHostIdentity,
  resolveDesktopTerminalEnvironmentTargets,
  toDesktopWindowTabId,
  type DesktopTerminalEnvironmentCandidate
} from './desktop-terminal-link-target'
import { onWorkspaceActivation } from './workspace-activation-signal'
import { activateAndRevealWorkspace } from './worktree-activation'

export {
  checkLocalDesktopTerminalTarget,
  matchesLocalDesktopHostIdentity,
  resolveDesktopTerminalEnvironmentTargets,
  toDesktopWindowTabId,
  type DesktopTerminalEnvironmentCandidate,
  type DesktopTerminalTargetResolution,
  type LocalDesktopHostIdentity
} from './desktop-terminal-link-target'

type NavigationSnapshot = Pick<
  AppState,
  'activeView' | 'activeWorktreeId' | 'activeWorkspaceExecutionHostId'
>

let desktopRevealGeneration = 0

function readNavigationSnapshot(): NavigationSnapshot {
  const state = useAppStore.getState()
  return {
    activeView: state.activeView,
    activeWorktreeId: state.activeWorktreeId,
    activeWorkspaceExecutionHostId: state.activeWorkspaceExecutionHostId
  }
}

function navigationChanged(before: NavigationSnapshot, after: NavigationSnapshot): boolean {
  return (
    before.activeView !== after.activeView ||
    before.activeWorktreeId !== after.activeWorktreeId ||
    before.activeWorkspaceExecutionHostId !== after.activeWorkspaceExecutionHostId
  )
}

// Track newer workspace/view navigation while awaiting async owner activation so late replies never hijack focus.
function createNavigationGuard(): { isSuperseded: () => boolean; stop: () => void } {
  const before = readNavigationSnapshot()
  let superseded = false
  const stopActivation = onWorkspaceActivation(() => {
    superseded = true
  })
  const stopStore =
    typeof useAppStore.subscribe === 'function'
      ? useAppStore.subscribe((state, previous) => {
          if (navigationChanged(previous, state)) {
            superseded = true
          }
        })
      : null
  return {
    isSuperseded: () => superseded || navigationChanged(before, readNavigationSnapshot()),
    stop: () => {
      stopActivation()
      stopStore?.()
    }
  }
}

async function tryRevealTerminalOnDesktopHost(args: {
  environmentId: string | null
  worktreeId: string
  tabId: string
  leafId: string | null
  executionHostId: ExecutionHostId
  allowOwnerActivationFallback: boolean
  isSuperseded?: () => boolean
}): Promise<boolean> {
  if (args.isSuperseded?.()) {
    return false
  }
  const windowTabId = toDesktopWindowTabId(args.tabId, args.environmentId)
  const localCheck = checkLocalDesktopTerminalTarget(
    useAppStore.getState(),
    args.worktreeId,
    windowTabId,
    args.leafId
  )
  if (localCheck === 'matched') {
    const activated = activateAndRevealWorkspace(args.worktreeId, {
      executionHostId: args.executionHostId
    })
    if (activated === false) {
      return false
    }
    activateTabAndFocusPane(windowTabId, args.leafId, {
      flashFocusedPane: true,
      collapseExpandedPane: true
    })
    void activateTerminalTabOnOwner(args.worktreeId, windowTabId, args.leafId, args.environmentId)
    return true
  }
  if (!args.allowOwnerActivationFallback || !args.environmentId) {
    return false
  }
  const ownerActivation = activateTerminalTabOnOwner(
    args.worktreeId,
    windowTabId,
    args.leafId,
    args.environmentId
  )
  if (!ownerActivation || !(await ownerActivation)) {
    return false
  }
  if (args.isSuperseded?.()) {
    return false
  }
  return (
    activateAndRevealWorkspace(args.worktreeId, {
      executionHostId: args.executionHostId,
      providesInitialSurface: true
    }) !== false
  )
}

/** Reveals a terminal pane on the local host or a paired server, loading the server's catalog once if needed. */
export async function revealTerminalOnDesktopHost(args: {
  environmentId: string | null
  worktreeId: string
  tabId: string
  leafId: string | null
}): Promise<boolean> {
  const generation = ++desktopRevealGeneration
  const executionHostId = args.environmentId
    ? toRuntimeExecutionHostId(args.environmentId)
    : LOCAL_EXECUTION_HOST_ID
  if (
    await tryRevealTerminalOnDesktopHost({
      ...args,
      executionHostId,
      allowOwnerActivationFallback: false
    })
  ) {
    return true
  }
  if (!args.environmentId) {
    return false
  }
  const navGuard = createNavigationGuard()
  const isSuperseded = (): boolean =>
    navGuard.isSuperseded() || desktopRevealGeneration !== generation
  try {
    await useAppStore.getState().fetchRuntimeEnvironmentRepos(args.environmentId)
    if (isSuperseded()) {
      return false
    }
    await refreshWebRuntimeSessionTabsSnapshot(args.environmentId, args.worktreeId).catch(() => {})
    if (isSuperseded()) {
      return false
    }
    return await tryRevealTerminalOnDesktopHost({
      ...args,
      executionHostId,
      allowOwnerActivationFallback: true,
      isSuperseded
    })
  } catch {
    return false
  } finally {
    navGuard.stop()
  }
}

async function openHandleOnDesktopEnvironment(
  handle: string,
  environmentId: string | null
): Promise<boolean> {
  const localMatch = findTerminalHandleTarget(handle, useAppStore.getState(), environmentId)
  if (localMatch) {
    return await revealTerminalOnDesktopHost({
      environmentId,
      worktreeId: localMatch.worktreeId,
      tabId: localMatch.tabId,
      leafId: localMatch.leafId
    })
  }
  if (environmentId === null) {
    try {
      const response = await callRuntimeRpc<{ focus: RuntimeTerminalFocus }>(
        { kind: 'local' },
        'terminal.focus',
        { terminal: handle, navigation: 'host' }
      )
      return response.focus.navigated === true
    } catch {
      return false
    }
  }
  try {
    const response = await callRuntimeRpc<{ terminal: RuntimeTerminalShow }>(
      { kind: 'environment', environmentId },
      'terminal.show',
      { terminal: handle }
    )
    return await revealTerminalOnDesktopHost({
      environmentId,
      worktreeId: response.terminal.worktreeId,
      tabId: response.terminal.tabId,
      leafId: response.terminal.leafId ?? null
    })
  } catch {
    return false
  }
}

function notifyUnavailableTerminal(): void {
  toast.info(
    translate(
      'bots.terminalLink.unavailable',
      'Terminal is no longer running or its host is unreachable.'
    )
  )
}

/** Opens a `[label](terminal:...)` link from Bot Chat or a Bot Item on desktop. */
export async function openDesktopTerminalLink(
  reference: BotTerminalReference,
  currentEnvironmentId: string | null
): Promise<boolean> {
  const navGuard = createNavigationGuard()
  try {
    let environments: readonly DesktopTerminalEnvironmentCandidate[] =
      useAppStore.getState().runtimeEnvironments ?? []
    if (environments.length === 0 && reference.environment !== null) {
      environments = (await window.api.runtimeEnvironments?.list?.().catch(() => [])) ?? []
      if (navGuard.isSuperseded()) {
        return false
      }
    }
    const resolution = resolveDesktopTerminalEnvironmentTargets(
      reference.environment,
      currentEnvironmentId,
      environments
    )
    if (resolution.kind === 'ambiguous') {
      toast.info(
        translate(
          'bots.terminalLink.ambiguousEnvironment',
          'Multiple paired servers match "{{environment}}".',
          { environment: reference.environment ?? '' }
        )
      )
      return false
    }
    if (resolution.kind === 'missing') {
      const localStatus = await window.api.runtime?.getStatus?.().catch(() => null)
      if (navGuard.isSuperseded()) {
        return false
      }
      const matchesLocal = matchesLocalDesktopHostIdentity(reference.environment, {
        runtimeId: localStatus?.runtimeId,
        machineName: localStatus?.machineName,
        installationId: localStatus?.hostDescriptor?.installationId
      })
      if (matchesLocal) {
        if (await openHandleOnDesktopEnvironment(reference.handle, null)) {
          return true
        }
        if (!navGuard.isSuperseded()) {
          notifyUnavailableTerminal()
        }
        return false
      }
      toast.info(
        translate(
          'bots.terminalLink.unknownEnvironment',
          'Server "{{environment}}" is not paired on this computer.',
          { environment: reference.environment ?? '' }
        )
      )
      return false
    }
    for (const environmentId of resolution.environmentIds) {
      if (await openHandleOnDesktopEnvironment(reference.handle, environmentId)) {
        return true
      }
      if (navGuard.isSuperseded()) {
        return false
      }
    }
    notifyUnavailableTerminal()
    return false
  } finally {
    navGuard.stop()
  }
}
