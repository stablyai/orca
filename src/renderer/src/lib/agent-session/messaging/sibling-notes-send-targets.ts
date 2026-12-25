import {
  canonicalExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getPtyExecutionHost } from '../../../../../shared/terminal/pty/lifecycle/terminal-execution-host'
import { composeWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../shared/worktree/types'
import { worktreeOwnerMatchesHost } from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import type { StructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { structuredChatTabById } from '../tab-identity/structured-chat-tab-index'
import {
  deriveNotesSendAgentTargets,
  type NotesSendAgentTarget,
  type NotesSendAgentTargetState
} from './notes-send-agent-targets'

export type SiblingNotesSendAgentTarget = NotesSendAgentTarget & {
  targetWorktreeId: string
  targetHostId?: ExecutionHostId
  workspaceLabel: string
  branch: string | null
}

function normalizedWorktreeHostIdentity(worktreeId: string, hostId?: ExecutionHostId): string {
  return composeWorktreeHostIdentity(
    canonicalExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID,
    worktreeId
  )
}

/** Flattens direct children and nested descendants under a bot's home folder, excluding the source workspace. */
export function collectSiblingWorkspaces(input: {
  sourceWorktreeId: string
  sourceHostId?: ExecutionHostId
  childWorktrees: readonly Worktree[]
  lineageChildrenByParentIdentity: ReadonlyMap<string, readonly Worktree[]>
  extraWorktrees?: readonly Worktree[]
}): Worktree[] {
  const {
    sourceWorktreeId,
    sourceHostId,
    childWorktrees,
    lineageChildrenByParentIdentity,
    extraWorktrees = []
  } = input
  const sourceIdentity = normalizedWorktreeHostIdentity(sourceWorktreeId, sourceHostId)
  const seen = new Set<string>()
  const result: Worktree[] = []

  const add = (worktree: Worktree): void => {
    if (worktree.isArchived) {
      return
    }
    const identity = normalizedWorktreeHostIdentity(worktree.id, worktree.hostId)
    if (identity === sourceIdentity || seen.has(identity)) {
      return
    }
    seen.add(identity)
    result.push(worktree)
  }

  for (const child of childWorktrees) {
    add(child)
  }
  for (const descendants of lineageChildrenByParentIdentity.values()) {
    for (const child of descendants) {
      add(child)
    }
  }
  for (const extra of extraWorktrees) {
    add(extra)
  }
  return result
}

function worktreeLabel(worktree: Pick<Worktree, 'displayName' | 'branch' | 'path' | 'id'>): string {
  const display = worktree.displayName.trim()
  if (display) {
    return display
  }
  const branch = worktree.branch.replace(/^refs\/heads\//, '').trim()
  if (branch && branch !== 'HEAD') {
    return branch
  }
  const leaf = worktree.path.split(/[\\/]/).findLast((part) => part.length > 0)
  return leaf || worktree.id
}

function targetMatchesSiblingHost(
  state: NotesSendAgentTargetState,
  sibling: Worktree,
  target: NotesSendAgentTarget,
  ownerState?: WorktreeRuntimeOwnerState
): boolean {
  if (target.messageTarget.kind === 'structured-session') {
    const tab = structuredChatTabById(state.unifiedTabsByWorktree, sibling.id, target.tabId)
    if (!tab) {
      return false
    }
    const explicitHostId = canonicalExecutionHostId(tab.executionHostId)
    if (explicitHostId) {
      return worktreeOwnerMatchesHost(sibling, explicitHostId)
    }
    const resolvedHostId = ownerState
      ? canonicalExecutionHostId(structuredAgentSessionOwnerForTab(ownerState, tab))
      : null
    return resolvedHostId !== null && worktreeOwnerMatchesHost(sibling, resolvedHostId)
  }
  if (target.messageTarget.kind === 'terminal') {
    const leafId = target.messageTarget.leafId
    const tab = state.tabsByWorktree[sibling.id]?.find((candidate) => candidate.id === target.tabId)
    const ptyId =
      state.terminalLayoutsByTabId[target.tabId]?.ptyIdsByLeafId?.[leafId] ??
      state.ptyIdsByTabId[target.tabId]?.[0] ??
      tab?.ptyId
    const ptyHost = getPtyExecutionHost(ptyId)
    if (ptyHost === 'foreign') {
      return !worktreeOwnerMatchesHost(sibling, LOCAL_EXECUTION_HOST_ID)
    }
    if (ptyHost) {
      return worktreeOwnerMatchesHost(sibling, ptyHost)
    }
    const connectionId = state.agentStatusByPaneKey.get(target.paneKey)?.connectionId?.trim()
    if (connectionId) {
      return worktreeOwnerMatchesHost(sibling, toSshExecutionHostId(connectionId))
    }
    return worktreeOwnerMatchesHost(sibling, LOCAL_EXECUTION_HOST_ID)
  }
  return true
}

/** Derives sendable agent targets across sibling child workspaces under the same Bot. */
export function deriveSiblingWorktreeSendTargets(input: {
  state: NotesSendAgentTargetState
  ownerState?: WorktreeRuntimeOwnerState
  siblingWorktrees: readonly Worktree[]
  chatNames: StructuredChatTabNames
}): SiblingNotesSendAgentTarget[] {
  const { state, ownerState, siblingWorktrees, chatNames } = input
  const targets: SiblingNotesSendAgentTarget[] = []
  const seenPanes = new Set<string>()

  for (const sibling of siblingWorktrees) {
    const rawTargets = deriveNotesSendAgentTargets(state, sibling.id, chatNames)
    const label = worktreeLabel(sibling)
    const cleanBranch = sibling.branch.replace(/^refs\/heads\//, '').trim()
    const branch = cleanBranch && cleanBranch !== 'HEAD' ? cleanBranch : null
    const hostKey = canonicalExecutionHostId(sibling.hostId) ?? LOCAL_EXECUTION_HOST_ID
    for (const target of rawTargets) {
      if (!targetMatchesSiblingHost(state, sibling, target, ownerState)) {
        continue
      }
      const dedupeKey = `${hostKey}\u0000${sibling.id}\u0000${target.paneKey}`
      if (seenPanes.has(dedupeKey)) {
        continue
      }
      seenPanes.add(dedupeKey)
      targets.push({
        ...target,
        messageTarget:
          target.messageTarget.kind === 'terminal'
            ? { ...target.messageTarget, worktreeId: sibling.id }
            : target.messageTarget.kind === 'structured-session'
              ? {
                  ...target.messageTarget,
                  worktreeId: sibling.id,
                  delivery: 'queue-if-active'
                }
              : target.messageTarget,
        targetWorktreeId: sibling.id,
        ...(sibling.hostId ? { targetHostId: sibling.hostId } : {}),
        workspaceLabel: label,
        branch
      })
    }
  }

  return targets.sort((a, b) => Number(b.status === 'eligible') - Number(a.status === 'eligible'))
}
