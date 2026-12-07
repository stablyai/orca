import type { AppState } from '@/store/types'
import {
  isLocalTerminalEnvironment,
  resolveTerminalEnvironmentMatch
} from '../../../../../shared/bots/bot-terminal-references'
import {
  isWebTerminalSurfaceTabId,
  toWebTerminalSurfaceTabId
} from '../../../../../shared/workspace-layout/terminal-surface-id'
import { collectLeafIds } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'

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
