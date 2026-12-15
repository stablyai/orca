import {
  canonicalExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  isRemoteRuntimePtyId,
  parseRemoteRuntimePtyId
} from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { composeWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../shared/worktree/types'
import { worktreeOwnerMatchesHost } from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import type { StructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-tab-name'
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
  target: NotesSendAgentTarget
): boolean {
  if (target.messageTarget.kind === 'structured-session') {
    const tab = structuredChatTabById(state.unifiedTabsByWorktree, sibling.id, target.tabId)
    const tabHostId = canonicalExecutionHostId(tab?.executionHostId)
    return !tabHostId || worktreeOwnerMatchesHost(sibling, tabHostId)
  }
  if (target.messageTarget.kind === 'terminal') {
    const leafId = target.messageTarget.leafId
    const tab = state.tabsByWorktree[sibling.id]?.find((candidate) => candidate.id === target.tabId)
    const ptyId =
      state.terminalLayoutsByTabId[target.tabId]?.ptyIdsByLeafId?.[leafId] ??
      state.ptyIdsByTabId[target.tabId]?.[0] ??
      tab?.ptyId
    if (ptyId && isRemoteRuntimePtyId(ptyId)) {
      const parsed = parseRemoteRuntimePtyId(ptyId)
      return parsed?.environmentId
        ? worktreeOwnerMatchesHost(sibling, toRuntimeExecutionHostId(parsed.environmentId))
        : !worktreeOwnerMatchesHost(sibling, LOCAL_EXECUTION_HOST_ID)
    }
    const connectionId = state.agentStatusByPaneKey.get(target.paneKey)?.connectionId?.trim()
    if (connectionId) {
      return worktreeOwnerMatchesHost(sibling, toSshExecutionHostId(connectionId))
    }
    if (ptyId && parseExecutionHostId(sibling.hostId)?.kind === 'runtime') {
      return false
    }
  }
  return true
}

/** Derives sendable agent targets across sibling child workspaces under the same Bot. */
export function deriveSiblingWorktreeSendTargets(input: {
  state: NotesSendAgentTargetState
  siblingWorktrees: readonly Worktree[]
  chatNames: StructuredChatTabNames
}): SiblingNotesSendAgentTarget[] {
  const { state, siblingWorktrees, chatNames } = input
  const targets: SiblingNotesSendAgentTarget[] = []
  const seenPanes = new Set<string>()

  for (const sibling of siblingWorktrees) {
    const rawTargets = deriveNotesSendAgentTargets(state, sibling.id, chatNames)
    const label = worktreeLabel(sibling)
    const cleanBranch = sibling.branch.replace(/^refs\/heads\//, '').trim()
    const branch = cleanBranch && cleanBranch !== 'HEAD' ? cleanBranch : null
    const hostKey = canonicalExecutionHostId(sibling.hostId) ?? LOCAL_EXECUTION_HOST_ID
    for (const target of rawTargets) {
      if (!targetMatchesSiblingHost(state, sibling, target)) {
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
