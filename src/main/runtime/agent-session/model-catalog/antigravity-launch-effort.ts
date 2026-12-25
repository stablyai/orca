import { checkAgentLaunchModelPreferences } from '../../../../shared/agent-launch/choices/agent-launch-model-preferences'
import { executionRuntimePlatform } from '../../../../shared/agent-launch/startup/agent-launch-runtime'
import { antigravityListedEfforts } from '../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import { getRepoSshConnectionId } from '../../../../shared/execution-host/execution-host'
import { getWorkspaceRuntimePreference } from '../../../../shared/execution-host/project-runtime-preference'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import {
  isWslShellName,
  resolveLocalWindowsTerminalRuntimeOptions
} from '../../../../shared/shell/launch/local-windows-terminal-runtime'
import { resolveTerminalStartupCwd } from '../../../../shared/shell/launch/terminal-startup-cwd'
import { projectGroupHookOwner } from '../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import { savedChatAuthIsPersonal } from '../../../antigravity/antigravity-chat-auth-method'
import { resolveWslSessionContext } from '../../../daemon/pty-subprocess/wsl-session-context'
import { resolveLocalProjectRuntime } from '../../../workspaces/execution-host/local-folder-runtime'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import {
  newWorktreeLaunchScope,
  resolveAgentLaunchRuntime,
  resolveLocalLaunchRuntime
} from '../../terminal/launch/agent-launch-scope-runtime'
import {
  runtimeRepoSelectorHostId,
  type RuntimeRepoSelector
} from '../../workspaces/catalog/runtime-repo-selector'

/** Usually already listed; a cold `agy models` takes a few seconds. */
const LISTING_WAIT_MS = 10_000

export type AntigravityLaunchTarget =
  | { kind: 'workspace'; scope: TerminalWorkspaceLaunchScope }
  | { kind: 'repo'; selector: RuntimeRepoSelector }
  | {
      kind: 'folder-create'
      projectGroupId: string
      folderPath?: string | null
      connectionId?: string | null
    }

type AntigravityCatalogRuntime = Pick<OrcaRuntimeService, 'requireStore'> &
  Partial<Pick<OrcaRuntimeService, 'showRepo' | 'structuredAgentModelCatalog'>>

function startsScopeOnNativeHost(
  store: RuntimeStore,
  scope: TerminalWorkspaceLaunchScope,
  cwd?: string
): boolean {
  const hostId = scope.folderWorkspace?.executionHostId ?? scope.repo?.executionHostId
  if (
    scope.connectionId ||
    (hostId && hostId !== 'local') ||
    isWslUncPath(scope.path) ||
    (cwd && isWslUncPath(cwd))
  ) {
    return false
  }
  const launchRuntime = resolveAgentLaunchRuntime(store, scope, undefined, 'antigravity')
  return (
    launchRuntime.platform === process.platform &&
    !isWslShellName(launchRuntime.pty.shellOverride) &&
    !resolveLocalLaunchRuntime({ launchRuntime, ...(cwd ? { cwd } : {}) }, scope, store).wsl
  )
}

function startsFolderCreateOnNativeHost(
  store: RuntimeStore,
  target: Extract<AntigravityLaunchTarget, { kind: 'folder-create' }>,
  cwd?: string
): boolean {
  if (target.connectionId || (cwd && isWslUncPath(cwd))) {
    return false
  }
  const group = store.getProjectGroups().find((entry) => entry.id === target.projectGroupId)
  if (
    !group ||
    group.connectionId ||
    (group.executionHostId && group.executionHostId !== 'local')
  ) {
    return false
  }
  const owner = projectGroupHookOwner(group)
  if (
    owner &&
    (getRepoSshConnectionId(owner) || (owner.executionHostId && owner.executionHostId !== 'local'))
  ) {
    return false
  }
  const effectivePath = target.folderPath?.trim() || group.parentPath || owner?.path || ''
  if (isWslUncPath(effectivePath)) {
    return false
  }
  const settings = store.getSettings()
  const project = store.getProjects().find((entry) => entry.id === target.projectGroupId)
  const preference = getWorkspaceRuntimePreference(
    project?.localWindowsRuntimePreference,
    effectivePath
  )
  const projectRuntime = resolveLocalProjectRuntime(
    store,
    { id: project?.id ?? target.projectGroupId, localWindowsRuntimePreference: preference },
    settings,
    Boolean(project?.localWindowsRuntimePreference) || preference.kind !== 'wsl'
  )
  if (projectRuntime.status === 'repair-required') {
    return false
  }
  const platform = executionRuntimePlatform(projectRuntime, effectivePath, process.platform)
  const pty =
    process.platform === 'win32'
      ? resolveLocalWindowsTerminalRuntimeOptions({
          requestedShellOverride: undefined,
          settings,
          projectRuntime:
            projectRuntime.runtime.kind === 'windows-host' ? undefined : projectRuntime
        })
      : {
          shellOverride: settings.terminalDefaultShell || undefined,
          terminalWindowsWslDistro: null
        }
  return (
    platform === process.platform &&
    !isWslShellName(pty.shellOverride) &&
    !resolveWslSessionContext({
      cwd: resolveTerminalStartupCwd(effectivePath, cwd) ?? effectivePath,
      shellOverride: pty.shellOverride,
      terminalWindowsWslDistro: pty.terminalWindowsWslDistro
    })
  )
}

async function targetStartsOnNativeHost(
  runtime: AntigravityCatalogRuntime,
  store: RuntimeStore,
  target: AntigravityLaunchTarget,
  cwd?: string
): Promise<boolean> {
  if (target.kind === 'workspace') {
    return startsScopeOnNativeHost(store, target.scope, cwd)
  }
  if (target.kind === 'repo') {
    const hostId = runtimeRepoSelectorHostId(target.selector)
    if (hostId && hostId !== 'local') {
      return false
    }
    const repo = await runtime.showRepo?.(target.selector)
    return repo
      ? startsScopeOnNativeHost(store, newWorktreeLaunchScope(repo, store.getSettings()), cwd)
      : false
  }
  return startsFolderCreateOnNativeHost(store, target, cwd)
}

/** The efforts this host's Antigravity listing offers the requested model for an agent.launch
 *  target. Undefined leaves the built-in list in charge: another host runs the agent, Chat uses
 *  non-personal auth, or no settled listing arrived in time. */
export async function readAntigravityLaunchListedEfforts(
  runtime: AntigravityCatalogRuntime,
  target: AntigravityLaunchTarget,
  model: string,
  effort: string,
  cwd?: string
): Promise<readonly string[] | undefined> {
  try {
    const store = runtime.requireStore()
    // Any other saved method lists a chat's own account, while a terminal launch runs agy's login.
    if (
      !savedChatAuthIsPersonal(store.getSettings().antigravityChatAuth) ||
      !(await targetStartsOnNativeHost(runtime, store, target, cwd))
    ) {
      return undefined
    }
    const catalog = await runtime.structuredAgentModelCatalog?.()
    const waiting = { waitForListing: true, deadline: Date.now() + LISTING_WAIT_MS }
    const read = async (options: { savedOnly?: true; relist?: true } | typeof waiting) => {
      const listing = await catalog?.read({ agent: 'antigravity', progress: false, ...options })
      return !listing ||
        listing.origin === 'unknown' ||
        listing.unavailable ||
        listing.listingInProgress ||
        listing.waitExpired
        ? undefined
        : antigravityListedEfforts(listing.models, model)
    }
    // An effort the built-in list accepts starts today without a listing, so it never waits for one.
    const needsListing =
      'refusal' in checkAgentLaunchModelPreferences({ agent: 'antigravity', model, effort })
    const listed = await read(needsListing ? waiting : { savedOnly: true })
    // Antigravity listings never expire, so an old one must not refuse a pair the account now has.
    return listed && !listed.includes(effort) ? await read({ ...waiting, relist: true }) : listed
  } catch {
    // The launch itself reports a bad target; an unread listing only leaves the built-in list.
    return undefined
  }
}
