import type { HttpLinkSourceOwner, HttpLinkStoreState } from './http-link-routing'
import { resolveSshWorkspaceBrowserRouteEligibility } from '../workspace/ssh-workspace-browser-route-eligibility'
import {
  toRuntimeExecutionHostId,
  toSshExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  serverForwardsWorkspacePorts,
  sshForwardsPorts
} from '@/lib/workspace-ports/server-port-forward-support'
import { isLoopbackBrowserUrl } from '../../../../../shared/browser/navigation/loopback-browser-url'
import {
  isLoopbackHttpUrl,
  parseLoopbackUrlWithPort,
  type LocalhostWorktreeLabelRoute
} from '../../../../../shared/workspace/ports/localhost-worktree-labels'
import type {
  WorkspacePort,
  WorkspacePortScanResult
} from '../../../../../shared/workspace/ports/workspace-ports'

export type LocalhostLinkRepo = {
  id: string
  displayName: string
}

export type LocalhostLinkProject = LocalhostLinkRepo

export type LocalhostLinkWorktree = {
  id: string
  projectId?: string
}

// Why: a remote process's loopback URL names its own host; only that host's Orca browser reaches it,
// unless its SSH host or paired server forwards its ports here, where the system browser opens the forward.
export function isRemoteLoopbackHttpLink(
  url: string | undefined,
  sourceOwner: HttpLinkSourceOwner | undefined,
  worktreeId?: string | null
): boolean {
  return (
    ((sourceOwner?.kind === 'ssh' && !sshForwardsPorts(sourceOwner.connectionId)) ||
      (sourceOwner?.kind === 'runtime' &&
        !serverForwardsWorkspacePorts(sourceOwner.runtimeEnvironmentId, worktreeId))) &&
    url !== undefined &&
    isLoopbackHttpUrl(url)
  )
}

/** Opens a link in the system browser; an SSH host's or paired server's own localhost opens through
 *  a forward of its port unless its SSH target browses from this device. */
export function openOwnedSystemHttpLink(
  url: string,
  sourceOwner: HttpLinkSourceOwner | undefined,
  worktreeId: string | null | undefined,
  openSystem: (url: string) => Promise<void>,
  state?: Pick<HttpLinkStoreState, 'settings' | 'runtimeEnvironments'>
): void {
  const sshRoute = resolveSshWorkspaceBrowserRouteEligibility(
    sourceOwner?.kind === 'ssh'
      ? toSshExecutionHostId(sourceOwner.connectionId)
      : sourceOwner?.kind === 'runtime'
        ? toRuntimeExecutionHostId(sourceOwner.runtimeEnvironmentId)
        : null,
    state?.settings,
    state?.runtimeEnvironments
  )
  if (
    (sourceOwner?.kind !== 'runtime' && sourceOwner?.kind !== 'ssh') ||
    sshRoute?.eligible === false ||
    !isLoopbackBrowserUrl(url)
  ) {
    void openSystem(url)
    return
  }
  // Loaded on demand: the opener reads the store, which imports link routing.
  void import('@/lib/workspace-ports/server-port-forward-open')
    .then(({ openServerLoopbackInSystemBrowser, openSshLoopbackInSystemBrowser }) =>
      sourceOwner.kind === 'ssh'
        ? openSshLoopbackInSystemBrowser(url, sourceOwner.connectionId)
        : openServerLoopbackInSystemBrowser(url, sourceOwner.runtimeEnvironmentId, worktreeId)
    )
    .catch((error: unknown) => console.error('Failed to open the server port:', error))
}

export function localhostLabelRouteForHttpLink(
  url: string,
  state: HttpLinkStoreState,
  sourceOwner?: HttpLinkSourceOwner
): LocalhostWorktreeLabelRoute | null {
  if (sourceOwner && sourceOwner.kind !== 'local') {
    return null
  }
  const sourceScan =
    sourceOwner?.kind === 'local'
      ? (state.workspacePortScansByKey?.['local:all'] ?? null)
      : undefined
  return localhostLabelRouteForTerminalLink(url, state, sourceOwner?.kind === 'local', sourceScan)
}

export async function openLabeledLocalhostLink(
  fallbackUrl: string,
  route: LocalhostWorktreeLabelRoute,
  open: (url: string) => void
): Promise<void> {
  try {
    const result = await window.api.localhostWorktreeLabels.register(route)
    open(result.url)
  } catch {
    open(fallbackUrl)
  }
}

function localhostLabelRouteForTerminalLink(
  rawUrl: string,
  state: HttpLinkStoreState,
  ignoreActiveRuntime = false,
  sourceScan?: WorkspacePortScanResult | null
): LocalhostWorktreeLabelRoute | null {
  if (
    state.settings?.localhostWorktreeLabelsEnabled !== true ||
    (!ignoreActiveRuntime && state.settings?.activeRuntimeEnvironmentId?.trim())
  ) {
    return null
  }
  // Why: only loopback links we can attribute to a scanned workspace port
  // should get a worktree label; everything else must stay as-is.
  const parsed = parseLoopbackUrlWithPort(rawUrl)
  if (!parsed) {
    return null
  }
  const scan = sourceScan === undefined ? state.workspacePortScan?.result : sourceScan
  const port = findWorkspacePortByNumber(scan, Number(parsed.port))
  if (!port) {
    return null
  }
  const repo = state.repos?.find((entry) => entry.id === port.owner.repoId) ?? null
  if (!repo) {
    return null
  }
  const worktree = findWorktreeById(state, port.owner.worktreeId)
  const project =
    worktree?.projectId && state.projects
      ? (state.projects.find((entry) => entry.id === worktree.projectId) ?? null)
      : null
  const projectSource = project ?? repo
  return {
    targetUrl: parsed.toString(),
    projectName: projectSource.displayName,
    worktreeName: port.owner.displayName,
    worktreePath: port.owner.path,
    repoId: repo.id,
    worktreeId: port.owner.worktreeId
  }
}

function findWorkspacePortByNumber(
  scan: WorkspacePortScanResult | null | undefined,
  portNumber: number
): (WorkspacePort & { kind: 'workspace' }) | null {
  const port =
    scan?.ports.find(
      (candidate): candidate is WorkspacePort & { kind: 'workspace' } =>
        candidate.kind === 'workspace' && candidate.port === portNumber
    ) ?? null
  return port
}

function findWorktreeById(
  state: HttpLinkStoreState,
  worktreeId: string
): LocalhostLinkWorktree | null {
  const fromAllWorktrees = state.allWorktrees?.().find((worktree) => worktree.id === worktreeId)
  if (fromAllWorktrees) {
    return fromAllWorktrees
  }
  const worktreesByRepo = state.worktreesByRepo ?? {}
  for (const worktrees of Object.values(worktreesByRepo)) {
    const worktree = worktrees.find((entry) => entry.id === worktreeId)
    if (worktree) {
      return worktree
    }
  }
  return null
}
