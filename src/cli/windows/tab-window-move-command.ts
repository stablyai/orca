import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import { structuredAgentSessionTabId } from '../../shared/agent-session/view/chat-pane-address'
import {
  isStructuredAgentSessionHostTabId,
  structuredAgentSessionHostTabId
} from '../../shared/agent-session/view/structured-agent-session-host-tab-id'
import { MAIN_WINDOW_KEY, workspaceIdentityOf } from '../../shared/window-ownership/window-claims'
import type {
  ClaimRefusalCode,
  ClaimResult,
  TabWindowItem,
  WindowMoveTabsRequest,
  WindowOwnershipListResult
} from '../../shared/window-ownership/window-ownership-contracts'
import type { RuntimeMobileSessionTabsSnapshot } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity
} from '../../shared/worktree/host-qualified-identity'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { chatSessionForTabId, copiedTabValue } from '../tab-reference/copied-tab-reference'
import { resolveWindowFocusKey } from './window-commands'

type TabWorkspace = { readonly hostId: ExecutionHostId; readonly workspaceKey: string }

type LocatedTab = { readonly workspace: TabWorkspace; readonly tabId: string }

type TabMoveTarget =
  | { readonly kind: 'new-window' }
  | { readonly kind: 'window'; readonly selector: string }
  | { readonly kind: 'back' }

function readMoveTarget(flags: Map<string, string | boolean>): TabMoveTarget {
  const windowSelector = getOptionalStringFlag(flags, 'window')
  const targets: TabMoveTarget[] = [
    ...(flags.get('new-window') === true ? [{ kind: 'new-window' } as const] : []),
    ...(windowSelector ? [{ kind: 'window', selector: windowSelector } as const] : []),
    ...(flags.get('back') === true ? [{ kind: 'back' } as const] : [])
  ]
  if (targets.length !== 1) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass exactly one of --new-window, --window <window> or --back.'
    )
  }
  return targets[0]
}

function workspaceOfWorktree(worktree: string): TabWorkspace {
  if (!isWorktreeHostIdentity(worktree)) {
    return { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: worktree }
  }
  return {
    hostId: getExecutionHostIdFromWorktreeHostIdentity(worktree) ?? LOCAL_EXECUTION_HOST_ID,
    workspaceKey: getWorktreeIdFromHostIdentity(worktree)
  }
}

/** Copy Tab ID names a chat `structured-agent-session-<id>` while the inventory lists `agent-session:<id>`. */
function chatTabLayoutId(
  snapshot: RuntimeMobileSessionTabsSnapshot,
  tabId: string,
  sessionId: string
): string | null {
  const live = snapshot.tabs.find(
    (tab) => tab.type === 'agent-session' && (tab.id === tabId || tab.sessionId === sessionId)
  )
  if (live) {
    return isStructuredAgentSessionHostTabId(live.id)
      ? structuredAgentSessionTabId(sessionId)
      : live.id
  }
  if (snapshot.tabGroups?.some((group) => group.tabOrder.includes(tabId))) {
    return tabId
  }
  return snapshot.tabGroups?.some((group) =>
    group.tabOrder.includes(structuredAgentSessionHostTabId(sessionId))
  )
    ? structuredAgentSessionTabId(sessionId)
    : null
}

/** The workspace whose layout lists this tab; every group is listed whichever window draws it. */
async function findTabWorkspace(client: RuntimeClient, tabId: string): Promise<LocatedTab> {
  const inventory = (
    await client.call<{ snapshots: RuntimeMobileSessionTabsSnapshot[] }>(
      'session.tabs.listAll',
      null
    )
  ).result
  const chatSession = chatSessionForTabId(tabId)
  for (const snapshot of inventory.snapshots ?? []) {
    const layoutTabId = chatSession
      ? chatTabLayoutId(snapshot, tabId, chatSession)
      : snapshot.tabGroups?.some((group) => group.tabOrder.includes(tabId))
        ? tabId
        : null
    if (layoutTabId) {
      return { workspace: workspaceOfWorktree(snapshot.worktree), tabId: layoutTabId }
    }
  }
  throw new RuntimeClientError(
    'tab_not_found',
    `Tab not found: ${tabId}. Copy its id from the tab's menu (Copy Tab ID).`
  )
}

function moveTabsInto(
  client: RuntimeClient,
  workspace: TabWorkspace,
  tabId: string,
  windowKey: string
): Promise<RuntimeRpcSuccess<ClaimResult>> {
  const request: WindowMoveTabsRequest = { ...workspace, tabIds: [tabId], target: { windowKey } }
  return client.call<ClaimResult>('window.moveTabs', request)
}

async function runTabMove(
  client: RuntimeClient,
  workspace: TabWorkspace,
  tabId: string,
  target: TabMoveTarget,
  focus: boolean
): Promise<RuntimeRpcSuccess<ClaimResult>> {
  if (target.kind === 'new-window') {
    const item: TabWindowItem = { kind: 'tab', ...workspace, tabId }
    // An agent's move opens the window behind the user's work unless --focus asks for it.
    return await client.call<ClaimResult>('window.claim', {
      item,
      target: 'new-window',
      cause: focus ? 'user' : 'agent',
      select: focus
    })
  }
  const listed = (await client.call<WindowOwnershipListResult>('window.list')).result
  if (target.kind === 'back') {
    const ownerWindowKey =
      listed.ownerByWorkspace[workspaceIdentityOf(workspace.hostId, workspace.workspaceKey)] ??
      MAIN_WINDOW_KEY
    return await moveTabsInto(client, workspace, tabId, ownerWindowKey)
  }
  const resolved = resolveWindowFocusKey(listed.windows, target.selector)
  return await moveTabsInto(client, workspace, tabId, resolved.windowKey)
}

function moveFailureMessage(code: ClaimRefusalCode): string {
  switch (code) {
    case 'busy':
      return 'This workspace is already moving between windows. Retry in a moment.'
    case 'invalid_target':
      return "That window does not show this tab's workspace. Pick one from `orca window list`."
    case 'item_not_found':
      return 'That tab is no longer open.'
    case 'host_outdated':
      return "Update Orca on this workspace's server to move its tabs between windows."
    case 'group_unsupported':
    case 'workspace_archived':
    case 'folder_project_unsupported':
    case 'target_failed':
    case 'commit_failed':
      return `Could not move the tab (${code}).`
  }
}

export const TAB_WINDOW_MOVE_HANDLERS: Record<string, CommandHandler> = {
  'tab move': async ({ flags, client, json }) => {
    const tabId = copiedTabValue(getRequiredStringFlag(flags, 'tab'))
    const target = readMoveTarget(flags)
    const located = await findTabWorkspace(client, tabId)
    const focus = flags.get('focus') === true
    const response = await runTabMove(client, located.workspace, located.tabId, target, focus)
    const result = response.result
    if (!result.ok) {
      throw new RuntimeClientError(result.code, result.message ?? moveFailureMessage(result.code))
    }
    // window.moveTabs never raises its target; --focus does it once the move has landed.
    if (focus && target.kind !== 'new-window') {
      await client.call<{ focused: boolean }>('window.focus', { windowKey: result.windowKey })
    }
    printResult(
      { ...response, result: { tabId, windowKey: result.windowKey } },
      json,
      (moved) => `Moved tab ${moved.tabId} to window ${moved.windowKey}`
    )
  }
}
