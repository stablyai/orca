import { parseResumeInvocations } from '../../../ai-vault/structured-sessions/resume-invocations'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import type { TerminalTabCreateReply } from '../../../../shared/workspace-layout/terminal-surfaces/terminal-reveal-identity'
import { applyRemoteViewerLaunchEnv } from './remote-viewer-launch-env'
import type { TerminalCreateOptions } from './terminal-create-options'
import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { ownerSurfacing } from './terminal-presentation'
import type { RuntimeWindow } from '../../window-ownership/runtime-window-contract'
import type { WorkspaceLookups } from '../../workspaces/catalog/workspace-lookups-contract'
import type { TerminalRecords } from '../records/terminal-records-contract'
import type { AgentLaunchControls } from './agent-launch-controls'
import type { SpawnedTerminals } from './spawned-terminals'
import type { RuntimeTerminalPresentation } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'

// Without a window, the missing piece the caller can supply is the workspace, so name that.
const NO_WORKSPACE_OR_WINDOW_MESSAGE =
  'No workspace was given or found for this terminal, and this Orca host has no open app window to create one in. Pass --worktree to choose a workspace. No terminal was created.'

type DesktopTerminalCreateParts = {
  window: Pick<RuntimeWindow, 'graphAuthority'>
  catalog: Pick<WorkspaceLookups, 'resolveTerminalWorkspaceLaunchScope'>
  records: Pick<TerminalRecords, 'paneWaits' | 'handles'>
  launches: Pick<AgentLaunchControls['preparation'], 'checkFreshStart'>
  spawned: Pick<SpawnedTerminals, 'executionHostMetadata'>
}

// Workspace-less creates target the window's current view, so only it can perform them.
export async function createDesktopTerminal(
  { window, catalog, records, launches, spawned }: DesktopTerminalCreateParts,
  opts: TerminalCreateOptions,
  presentation: RuntimeTerminalPresentation | undefined
): Promise<RuntimeTerminalCreate> {
  if (opts.claudeAccountId) {
    // Why: only the background lane reaches the PTY spawn that honours the pinned account.
    throw new Error('A Claude --account launch requires a workspace selector.')
  }
  // Without a workspace there is no host on which to resolve a shell.
  if (opts.shellOverride) {
    throw new Error(
      `--shell ${opts.shellOverride} needs a workspace, because the shell is resolved on the workspace's execution host. No terminal was created.`
    )
  }
  opts = applyRemoteViewerLaunchEnv(opts, opts.terminalImageViewerSupported)
  window.graphAuthority.assertReady()
  const windowId = window.graphAuthority.requireLiveWindowId(NO_WORKSPACE_OR_WINDOW_MESSAGE)
  const request = (payload: object) =>
    getRuntimeDesktopSurface().requestRenderer<TerminalTabCreateReply>(windowId, {
      channel: 'terminal:requestTabCreate',
      replyChannel: 'terminal:tabCreateReply',
      timeoutMs: 10000,
      timeoutMessage: 'Terminal creation timed out',
      payload
    })
  // Only the window knows the active workspace. Pin it so the checked command cannot switch hosts.
  let worktreeId: string | undefined
  if (opts.checkResume && opts.command && parseResumeInvocations(opts.command).length) {
    const active = await request({ resolveWorktreeOnly: true })
    worktreeId = active.worktreeId
    if (!worktreeId) {
      throw new Error(active.error ?? 'runtime_unavailable')
    }
    const workspace = await catalog.resolveTerminalWorkspaceLaunchScope(
      `id:${physicalWorkspaceOf(worktreeId)}`,
      undefined,
      { readOnly: true }
    )
    await launches.checkFreshStart(workspace, opts.cwd || workspace.path, undefined, opts, opts)
  }
  const response = await request({
    ...(worktreeId ? { worktreeId } : {}),
    command: opts.command,
    cwd: opts.cwd,
    ...(opts.env ? { env: opts.env } : {}),
    ...(opts.launchConfig ? { launchConfig: opts.launchConfig } : {}),
    ...(opts.resumeProviderSession ? { resumeProviderSession: opts.resumeProviderSession } : {}),
    ...(opts.checkResume === 'saved' ? { resumeOrigin: 'saved' } : {}),
    ...(opts.launchToken ? { launchToken: opts.launchToken } : {}),
    ...(opts.launchAgent ? { launchAgent: opts.launchAgent } : {}),
    ...(opts.trustWorktreeId ? { trustWorktreeId: opts.trustWorktreeId } : {}),
    ...(opts.viewMode ? { viewMode: opts.viewMode } : {}),
    startupCommandDelivery: opts.startupCommandDelivery,
    title: opts.title,
    activate: presentation === 'focused',
    ...(presentation ? { presentation } : {}),
    ...ownerSurfacing(opts.surfaceOwner !== false)
  })
  if (response.error) {
    throw new Error(response.error)
  }
  const reply = { tabId: response.tabId!, title: response.title ?? opts.title ?? '' }
  const handle = await records.paneWaits.waitForTabHandle(reply.tabId)
  return {
    handle,
    tabId: reply.tabId,
    worktreeId: '',
    title: reply.title,
    ...spawned.executionHostMetadata(records.handles.get(handle)?.ptyId ?? null),
    surface: 'visible'
  }
}
