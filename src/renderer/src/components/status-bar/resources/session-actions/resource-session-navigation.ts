import { parsePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { collectLeafIds } from '../../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import type { TerminalLayoutSnapshot } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { toast } from 'sonner'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { errorMessage } from '../../../../../../shared/errors/error-message'
import { openAiVaultSessionLazily } from '@/lib/agent-session/open/open-ai-vault-session-lazily'
import { noteUserWorkspaceSwitch } from '@/lib/workspace/activation/workspace-switch-user-act'

type TabLookup = Record<string, { id: string }[]>

export type ResourceSessionNavigationDeps = {
  tabsByWorktree: TabLookup
  /** Current pane layouts; a restored terminal's recorded pane may no longer exist in its tab. */
  terminalLayoutsByTabId: Record<string, TerminalLayoutSnapshot | undefined>
  setActiveView: (view: 'terminal') => void
  activateAndRevealWorktree: (worktreeId: string) => unknown
  activateTabAndFocusPane: (
    tabId: string,
    leafId: string | null,
    opts: { flashFocusedPane: true; scrollToBottomIfOutputSinceLastView: true }
  ) => void
}

export function isResourceSessionActivationKey(key: string): boolean {
  return key === 'Enter' || key === ' '
}

export function navigateResourceSessionToTab(
  tabId: string,
  paneKey: string | null,
  deps: ResourceSessionNavigationDeps
): void {
  for (const [worktreeId, tabs] of Object.entries(deps.tabsByWorktree)) {
    if (tabs.some((tab) => tab.id === tabId)) {
      deps.activateAndRevealWorktree(worktreeId)
      break
    }
  }

  // Always reveal terminal view because stale tab mappings can bypass the workspace navigation that normally switches it.
  deps.setActiveView('terminal')

  // Stable leaf UUIDs identify panes; legacy numeric keys, and a pane the tab no longer has, fall back to tab activation.
  const parsed = paneKey ? parsePaneKey(paneKey) : null
  const leafId =
    parsed?.tabId === tabId &&
    collectLeafIds(deps.terminalLayoutsByTabId[tabId]?.root).includes(parsed.leafId)
      ? parsed.leafId
      : null
  deps.activateTabAndFocusPane(tabId, leafId, {
    flashFocusedPane: true,
    scrollToBottomIfOutputSinceLastView: true
  })
}

/** Opens a chat row the way a history click does: a background chat is revealed, a group member opens its room. Returns false only when superseded. */
export async function openResourceChat(
  worktreeId: string,
  agentSessionId: string,
  /** The paired host that sampled the row; without one, this machine sampled it. A same-id twin never takes the open. */
  runtimeHostId?: string
): Promise<boolean> {
  noteUserWorkspaceSwitch(worktreeId)
  const host = parseExecutionHostId(runtimeHostId)
  let superseded = false
  // Openers toast their own outcomes; only a thrown message, such as a missing group room, reaches here.
  try {
    await openAiVaultSessionLazily(
      { structuredSession: { workspaceId: worktreeId, sessionId: agentSessionId } },
      {
        retry: () => openResourceChat(worktreeId, agentSessionId, runtimeHostId),
        onSuperseded: () => {
          superseded = true
        }
      },
      host?.kind === 'runtime'
        ? { kind: 'environment', environmentId: host.environmentId }
        : { kind: 'local' }
    )
    return !superseded
  } catch (error: unknown) {
    toast.error(errorMessage(error))
    return true
  }
}
