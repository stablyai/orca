import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { findTerminalHandleTarget } from '@/components/terminal-pane/links/handles/terminal-handle-links'
import { activateTabAndFocusPane } from '@/lib/workspace/tabs/activate-tab-and-focus-pane'
import { activateTerminalTabOnOwner } from '@/lib/workspace/tabs/terminal-tab-owner-activation'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { refreshWebRuntimeSessionTabsSnapshot } from '@/runtime/web-session-tabs-sync/inventory/web-runtime-session-snapshot'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import {
  isLocalTerminalEnvironment,
  resolveTerminalEnvironmentMatch,
  type BotTerminalReference
} from '../../../../../shared/bots/bot-terminal-references'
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
  isWebTerminalSurfaceTabId,
  toWebTerminalSurfaceTabId
} from '../../../../../shared/workspace-layout/terminal-surface-id'
import { collectLeafIds } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import { activateAndRevealWorkspace } from './worktree-activation'

export type DesktopTerminalEnvironmentCandidate = {
  id: string
  name: string
  runtimeId?: string | null
}

export type LocalDesktopHostIdentity = {
  runtimeId?: string | null
  machineName?: string | null
  installationId?: string | null
}

export type DesktopTerminalTargetResolution =
  | { kind: 'targets'; environmentIds: (string | null)[] }
  | { kind: 'ambiguous' }
  | { kind: 'missing' }

/** True only when `selector` explicitly identifies this computer (runtimeId, installationId, or machineName). */
export function matchesLocalDesktopHostIdentity(
  selector: string | null | undefined,
  identity: LocalDesktopHostIdentity | null | undefined
): boolean {
  const trimmed = selector?.trim()
  if (!trimmed || !identity) {
    return false
  }
  const bare = trimmed.startsWith('runtime:') ? trimmed.slice('runtime:'.length) : trimmed
  if (identity.runtimeId && (trimmed === identity.runtimeId || bare === identity.runtimeId)) {
    return true
  }
  if (
    identity.installationId &&
    (trimmed === identity.installationId || bare === identity.installationId)
  ) {
    return true
  }
  const machineName = identity.machineName?.trim()
  if (machineName && trimmed.toLowerCase() === machineName.toLowerCase()) {
    return true
  }
  return false
}

/** Checks whether `tabId` is locally mirrored under `worktreeId` and (when given) still contains `leafId`. */
export function checkLocalDesktopTerminalTarget(
  state: Pick<AppState, 'tabsByWorktree' | 'terminalLayoutsByTabId'>,
  worktreeId: string,
  tabId: string,
  leafId: string | null
): 'matched' | 'leaf-missing' | 'tab-missing' {
  const tabs = state.tabsByWorktree?.[worktreeId] ?? []
  if (!tabs.some((tab) => tab.id === tabId)) {
    return 'tab-missing'
  }
  if (leafId === null) {
    return 'matched'
  }
  const layout = state.terminalLayoutsByTabId?.[tabId]
  if (!layout) {
    return 'leaf-missing'
  }
  if (
    collectLeafIds(layout.root).includes(leafId) ||
    Boolean(layout.ptyIdsByLeafId && Object.hasOwn(layout.ptyIdsByLeafId, leafId))
  ) {
    return 'matched'
  }
  return 'leaf-missing'
}

/** Resolves a `terminal:` link's environment selector to candidate desktop runtime environment IDs (`null` = local). */
export function resolveDesktopTerminalEnvironmentTargets(
  environment: string | null,
  currentEnvironmentId: string | null,
  runtimeEnvironments: readonly DesktopTerminalEnvironmentCandidate[]
): DesktopTerminalTargetResolution {
  if (environment === null) {
    return { kind: 'targets', environmentIds: [currentEnvironmentId] }
  }
  if (isLocalTerminalEnvironment(environment)) {
    return {
      kind: 'targets',
      environmentIds: currentEnvironmentId !== null ? [currentEnvironmentId, null] : [null]
    }
  }
  const match = resolveTerminalEnvironmentMatch(environment, runtimeEnvironments)
  if (match.kind === 'matched') {
    return { kind: 'targets', environmentIds: [match.item.id] }
  }
  return { kind: match.kind }
}

/** Converts a paired server's raw tab ID into the prefixed mirror ID the desktop store holds. */
export function toDesktopWindowTabId(tabId: string, environmentId: string | null): string {
  return environmentId && !isWebTerminalSurfaceTabId(tabId)
    ? toWebTerminalSurfaceTabId(tabId)
    : tabId
}

async function tryRevealTerminalOnDesktopHost(args: {
  environmentId: string | null
  worktreeId: string
  tabId: string
  leafId: string | null
  executionHostId: ExecutionHostId
  allowOwnerActivationFallback: boolean
}): Promise<boolean> {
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
  try {
    await useAppStore.getState().fetchRuntimeEnvironmentRepos(args.environmentId)
    await refreshWebRuntimeSessionTabsSnapshot(args.environmentId, args.worktreeId).catch(() => {})
    return await tryRevealTerminalOnDesktopHost({
      ...args,
      executionHostId,
      allowOwnerActivationFallback: true
    })
  } catch {
    return false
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

/** Opens a `[label](terminal:...)` link from Bot Chat or a Bot Item on desktop. */
export async function openDesktopTerminalLink(
  reference: BotTerminalReference,
  currentEnvironmentId: string | null
): Promise<boolean> {
  let environments: readonly DesktopTerminalEnvironmentCandidate[] =
    useAppStore.getState().runtimeEnvironments ?? []
  if (environments.length === 0 && reference.environment !== null) {
    environments = (await window.api.runtimeEnvironments?.list?.().catch(() => [])) ?? []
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
    const matchesLocal = matchesLocalDesktopHostIdentity(reference.environment, {
      runtimeId: localStatus?.runtimeId,
      machineName: localStatus?.machineName,
      installationId: localStatus?.hostDescriptor?.installationId
    })
    if (matchesLocal) {
      if (await openHandleOnDesktopEnvironment(reference.handle, null)) {
        return true
      }
      toast.info(
        translate(
          'bots.terminalLink.unavailable',
          'Terminal is no longer running or its host is unreachable.'
        )
      )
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
  }
  toast.info(
    translate(
      'bots.terminalLink.unavailable',
      'Terminal is no longer running or its host is unreachable.'
    )
  )
  return false
}
