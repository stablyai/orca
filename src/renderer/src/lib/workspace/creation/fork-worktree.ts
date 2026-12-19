import { resolveOwner } from '@/lib/workspace/ownership/resolve-owner'
import {
  resolveCreatedWorkspaceOtherOwner,
  type CreatedWorkspaceOtherOwner
} from '@/runtime/window-ownership/window-ownership-created-elsewhere-toast'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import { sliceAtCodeUnitLimit } from '../../../../../shared/text/surrogate-safe-text-slice'
import { confirmWorkspaceSetupDecision } from '@/lib/workspace/creation/setup/workspace-setup-trust'
import { pickApprovedSetupHashes } from '../../../../../shared/worktree/creation/approved-setup-hashes'
import { setupHooksCreateSource } from '../../../../../shared/worktree/setup-hooks-create-source'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { slugifyForWorkspaceName } from '../../../../../shared/workspace/naming/workspace-name'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import type { WorkspaceSource } from '../../../../../shared/workspace/creation/workspace-source'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'

/** A fork's name: its source's, marked as a fork. */
export function forkWorkspaceName(sourceName: string): string {
  return slugifyForWorkspaceName(`${sourceName}-fork`) || 'session-fork'
}

function forkDisplayNameTemplate(name: string): string {
  return translate(
    'auto.components.terminal.pane.terminal.agent.session.fork.displayName',
    'Fork of {{name}}',
    { name }
  )
}

/** A fork's default title: the source's, marked as a fork and capped at 120 code units. */
export function forkDisplayName(sourceName: string): string {
  return forkDisplayNameTemplate(
    sliceAtCodeUnitLimit(sourceName, Math.max(1, 120 - forkDisplayNameTemplate('').length))
  )
}

/** The source's branch when it is a git worktree a fork can branch from; null otherwise. */
export function forkableWorktreeBranch(
  worktree:
    | { branch?: string | null; isArchived?: boolean; isBare?: boolean; repoId?: string }
    | null
    | undefined,
  repo: { kind?: string } | null | undefined,
  worktreeId: string
): string | null {
  const branch = worktree?.branch?.trim()
  if (
    worktreeId === FLOATING_TERMINAL_WORKTREE_ID ||
    !branch ||
    worktree?.isArchived ||
    worktree?.isBare ||
    !repo ||
    repo.kind === 'folder'
  ) {
    return null
  }
  return branch
}

/** The transport that owns the source: its server, else where this app reaches it (local or SSH). */
export function forkCreationHostId(
  state: Parameters<typeof resolveOwner>[0],
  worktreeId: string
): ExecutionHostId | undefined {
  const owner = resolveOwner(state, { workspaceId: worktreeId })
  if (owner.kind !== 'resolved') {
    return undefined
  }
  const { endpoint, at } = owner.owner
  return endpoint.kind === 'environment' ? toRuntimeExecutionHostId(endpoint.environmentId) : at
}

type CreatedForkWorktree = Awaited<
  ReturnType<ReturnType<typeof useAppStore.getState>['createWorktree']>
>['worktree']

/** Creates a sibling worktree for a fork on its source's host; throws what creation threw, and is
 *  null when the person cancels the setup-hook confirmation. Without `baseBranch` the new branch
 *  starts from the project's default base. `otherOwner` is set when another window owns it. */
export async function createForkWorktree(input: {
  sourceWorktreeId: string
  repoId: string
  /** Names the fork; its display name also leads with the source's own display name when set. */
  sourceName: string
  sourceDisplayName?: string
  baseBranch?: string
  agent?: TuiAgent
  source: WorkspaceSource
  /** The name and title the person chose; absent, derived from the source. */
  name?: string
  displayName?: string
  /** Nests the fork under its source in the sidebar. */
  nestUnderSource?: boolean
}): Promise<{
  worktree: CreatedForkWorktree
  otherOwner: CreatedWorkspaceOtherOwner | null
} | null> {
  const store = useAppStore.getState()
  const name = input.name || forkWorkspaceName(input.sourceName)
  const executionHostId = forkCreationHostId(store, input.sourceWorktreeId)
  const confirmedSetup = await confirmWorkspaceSetupDecision(
    useAppStore.getState,
    input.repoId,
    'inherit',
    executionHostId,
    () => false,
    undefined,
    setupHooksCreateSource({ baseBranch: input.baseBranch })
  )
  if (confirmedSetup === 'cancelled') {
    return null
  }
  const created = await store.createWorktree(
    input.repoId,
    name,
    input.baseBranch,
    confirmedSetup.setupDecision,
    undefined,
    input.source,
    input.displayName || forkDisplayName(input.sourceDisplayName || name),
    undefined,
    undefined,
    undefined,
    input.agent,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    // Why: a project two hosts publish refuses a host-less create; the fork belongs on its source's host.
    {
      executionHostId,
      ...pickApprovedSetupHashes(confirmedSetup),
      ...(input.nestUnderSource ? { parentWorktreeId: input.sourceWorktreeId } : {})
    }
  )
  return {
    worktree: created.worktree,
    otherOwner: resolveCreatedWorkspaceOtherOwner(created, executionHostId, {
      repoId: input.repoId,
      hasParentWorktree: input.nestUnderSource
    })
  }
}
