import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import { MAIN_WINDOW_KEY, workspaceIdentityOf } from '../../shared/window-ownership/window-claims'
import type {
  ClaimRefusalCode,
  ClaimResult,
  TabWindowItem,
  WindowMoveTabsRequest,
  WindowOwnershipListResult
} from '../../shared/window-ownership/window-ownership-contracts'
import type {
  RuntimeMobileSessionTabMoveResult,
  RuntimeMobileSessionTabsResult
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity
} from '../../shared/worktree/host-qualified-identity'
import { isBrowserTabSplitDirection } from '#shared/browser/workspaces/browser-tab-split-direction'
import type { GroupSide } from '#shared/workspace-layout/workspace-layout-command-types'
import { getOptionalStringFlagAllowingEmpty, getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { findTab, type TabInGroup } from '../tab-reference/tab-group-reference'
import { resolveWindowFocusKey } from './window-commands'

type TabWorkspace = { readonly hostId: ExecutionHostId; readonly workspaceKey: string }

type TabMoveTarget =
  | { readonly kind: 'new-window' }
  | { readonly kind: 'window'; readonly selector: string }
  | { readonly kind: 'back' }
  | { readonly kind: 'split'; readonly direction: GroupSide; readonly of?: string }

function readMoveTarget(flags: Map<string, string | boolean>): TabMoveTarget {
  const windowSelector = getOptionalStringFlagAllowingEmpty(flags, 'window')
  const split = getOptionalStringFlagAllowingEmpty(flags, 'split')
  const of = getOptionalStringFlagAllowingEmpty(flags, 'of')
  if (split !== undefined && !isBrowserTabSplitDirection(split)) {
    throw new RuntimeClientError('invalid_argument', '--split must be right, left, down, or up')
  }
  if (of !== undefined && split === undefined) {
    throw new RuntimeClientError('invalid_argument', '--of only applies with --split.')
  }
  if (of?.trim() === '') {
    throw new RuntimeClientError('invalid_argument', '--of needs a tab id.')
  }
  // A blank selector prefix-matches a sole window.
  if (windowSelector?.trim() === '') {
    throw new RuntimeClientError(
      'invalid_argument',
      '--window needs a window key or title from `orca window list`.'
    )
  }
  const targets: TabMoveTarget[] = [
    ...(split ? [{ kind: 'split', direction: split, of } as const] : []),
    ...(flags.get('new-window') === true ? [{ kind: 'new-window' } as const] : []),
    ...(windowSelector !== undefined
      ? [{ kind: 'window', selector: windowSelector } as const]
      : []),
    ...(flags.get('back') === true ? [{ kind: 'back' } as const] : [])
  ]
  if (targets.length !== 1) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass exactly one of --new-window, --window <window>, --back or --split <direction>.'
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
  target: Exclude<TabMoveTarget, { kind: 'split' }>,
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

// Best effort for hosts that omit `noOp`; a false failure would invite a second split.
async function sameGroupSplitChangedNothing(
  client: RuntimeClient,
  moved: TabInGroup,
  beside: TabInGroup
): Promise<boolean> {
  if (beside.group.id !== moved.group.id || moved.group.tabOrder.length > 1) {
    return false
  }
  const listed = await client
    .call<{ snapshots: RuntimeMobileSessionTabsResult[] }>('session.tabs.listAll', null)
    .catch(() => null)
  const after = listed?.result.snapshots?.find(
    (snapshot) => snapshot.worktree === moved.snapshot.worktree
  )
  const group = after?.tabGroups?.find((candidate) => candidate.tabOrder.includes(moved.tabId))
  return group?.id === moved.group.id
}

async function runTabSplit(
  client: RuntimeClient,
  inventory: readonly RuntimeMobileSessionTabsResult[],
  reference: string,
  target: Extract<TabMoveTarget, { kind: 'split' }>,
  json: boolean
): Promise<void> {
  const moved = await findTab(client, inventory, reference)
  const beside = target.of === undefined ? moved : await findTab(client, inventory, target.of)
  if (beside.snapshot.worktree !== moved.snapshot.worktree) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--of must name a tab in the same workspace as --tab.'
    )
  }
  const response = await client.call<RuntimeMobileSessionTabMoveResult>('session.tabs.move', {
    worktree: `id:${moved.snapshot.worktree}`,
    tabId: moved.tabId,
    targetGroupId: beside.group.id,
    kind: 'split',
    splitDirection: target.direction
  })
  const noOp = response.result.noOp ?? (await sameGroupSplitChangedNothing(client, moved, beside))
  if (noOp) {
    throw new RuntimeClientError(
      'invalid_argument',
      beside.group.id === moved.group.id
        ? `Tab ${moved.tabId} is the only tab in its pane; pass --of <tab id> to split beside another pane.`
        : `Tab ${moved.tabId} is already in a pane of its own on that side.`
    )
  }
  printResult(
    {
      ...response,
      result: { tabId: moved.tabId, split: target.direction, besideGroupId: beside.group.id }
    },
    json,
    (result) => `Moved tab ${result.tabId} to a new ${result.split} split`
  )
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
    const reference = getRequiredStringFlag(flags, 'tab')
    if (!reference.trim()) {
      throw new RuntimeClientError('invalid_argument', '--tab needs a tab id.')
    }
    const target = readMoveTarget(flags)
    const focus = flags.get('focus') === true
    if (target.kind === 'split' && focus) {
      throw new RuntimeClientError('invalid_argument', '--focus does not apply to --split.')
    }
    const listed = await client.call<{ snapshots: RuntimeMobileSessionTabsResult[] }>(
      'session.tabs.listAll',
      null
    )
    const inventory = listed.result.snapshots ?? []
    if (target.kind === 'split') {
      await runTabSplit(client, inventory, reference, target, json)
      return
    }
    const { tabId, snapshot } = await findTab(client, inventory, reference)
    const workspace = workspaceOfWorktree(snapshot.worktree)
    const response = await runTabMove(client, workspace, tabId, target, focus)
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
