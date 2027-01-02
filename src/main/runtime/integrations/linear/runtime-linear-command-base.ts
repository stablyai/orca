import type { RuntimeClientEvent } from '#shared/remote-runtime/session-graph/runtime-client-events'
import type { RuntimeTerminalShow } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import {
  linearError,
  LinearAgentAccessError
} from '../../../linear/issues/context/linear-access-errors'
import { readLinearIssueContext } from '../../../linear/issues/context/read-issue-context'
import type { LinearCurrentIssueContextHints } from '#shared/linear/agent-access'
import { getIssueByUuidForAgent as getLinearIssueByUuidForAgent } from '../../../linear/issues/linear-issue-lookups'
import type { LinearAgentWriteTarget } from './linear-agent-write-target'
import { resolve } from 'node:path'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import {
  getLinearCurrentIssueFromWorktree,
  resolveLegacyLinearLinkWorkspace
} from '../../../linear/issues/context/worktree-current-issue'
import { isWslMoveWorktreeBlocked } from '../../../persistence/moving-wsl-projects/orchestration/wsl-move-background-backoff'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { readLinearWriteLookup } from './linear-read-failure'

export type RuntimeLinearCommandPorts = {
  runtimeAvailable: () => boolean
  showTerminal: (handle: string) => Promise<RuntimeTerminalShow>
  resolveWorkspaceSelector: (selector: string) => Promise<ResolvedWorktree>
  listResolvedWorktrees: () => Promise<ResolvedWorktree[]>
  setWorktreeMeta: (
    worktree: Pick<
      ResolvedWorktree,
      | 'id'
      | 'hostId'
      | 'linkedLinearIssue'
      | 'linkedLinearIssueWorkspaceId'
      | 'linkedLinearIssueOrganizationUrlKey'
    >,
    meta: {
      linkedLinearIssueWorkspaceId: string
      linkedLinearIssueOrganizationUrlKey: string | null
    }
  ) => void
  emitClientEvent: (event: LinearLinkedIssueUpdatedEvent) => void
}

export class RuntimeLinearCommandBase {
  constructor(private readonly ports: RuntimeLinearCommandPorts) {}

  async linearResolveCurrentIssue(
    context?: LinearCurrentIssueContextHints,
    signal?: AbortSignal
  ): Promise<ReturnType<typeof getLinearCurrentIssueFromWorktree>> {
    if (!this.ports.runtimeAvailable()) {
      throw new Error('runtime_unavailable')
    }

    let worktree: ResolvedWorktree | null = null
    if (context?.terminalHandle) {
      try {
        const terminal = await this.ports.showTerminal(context.terminalHandle)
        if (context.worktreeId && context.worktreeId !== terminal.worktreeId) {
          throw new LinearAgentAccessError(
            'linear_permission_denied',
            'The provided Linear worktree context does not match the caller terminal.'
          )
        }
        worktree = await this.ports.resolveWorkspaceSelector(`id:${terminal.worktreeId}`)
      } catch (error) {
        if (error instanceof LinearAgentAccessError) {
          throw error
        }
        if (context.remote === true || context.worktreeId) {
          throw new LinearAgentAccessError(
            'linear_issue_required',
            'Could not verify the current Linear-linked worktree.'
          )
        }
      }
    }

    if (!worktree && context?.remote !== true && context?.cwd) {
      worktree = await this.resolveWorktreeForContainedPath(context.cwd)
      if (!worktree) {
        throw new LinearAgentAccessError(
          'linear_issue_required',
          'Run --current from inside an Orca-managed worktree or pass an issue id.'
        )
      }
    }

    if (!worktree) {
      throw new LinearAgentAccessError(
        'linear_issue_required',
        'Run --current from inside an Orca-managed worktree or pass an issue id.'
      )
    }

    signal?.throwIfAborted()
    const link = getLinearCurrentIssueFromWorktree(worktree)
    if (!link.workspaceId) {
      // Sign-ins that can't be read leave the link its address; a team's bot needs none of them.
      const backfill = await resolveLegacyLinearLinkWorkspace(
        worktree.linkedLinearIssue ?? '',
        worktree.linkedLinearIssueOrganizationUrlKey
      ).catch(() => undefined)
      if (backfill?.workspaceId) {
        // The answer still serves this lookup; persisting it waits out a WSL move. Folder workspaces keep links on their own row, not in worktree metadata.
        if (
          parseWorkspaceKey(worktree.id)?.type !== 'folder' &&
          !isWslMoveWorktreeBlocked(worktree.id, worktree.hostId, worktree.path)
        ) {
          this.ports.setWorktreeMeta(worktree, {
            linkedLinearIssueWorkspaceId: backfill.workspaceId,
            linkedLinearIssueOrganizationUrlKey: backfill.organizationUrlKey ?? null
          })
        }
        return {
          ...link,
          workspaceId: backfill.workspaceId,
          organizationUrlKey: backfill.organizationUrlKey ?? link.organizationUrlKey,
          backfill
        }
      }
    }
    return link
  }

  public async resolveLinearAgentWriteTarget(
    params: {
      input?: string
      current?: boolean
      workspaceId?: string
      context?: LinearCurrentIssueContextHints
    },
    signal?: AbortSignal
  ): Promise<LinearAgentWriteTarget> {
    signal?.throwIfAborted()
    const result = await readLinearIssueContext(
      {
        input: params.input,
        current: params.current,
        workspaceId: params.workspaceId,
        include: {
          comments: false,
          children: false,
          attachments: false,
          relations: false,
          activity: false
        },
        depth: 0,
        context: params.context
      },
      (context) => this.linearResolveCurrentIssue(context, signal),
      signal,
      'write'
    )
    return { issue: result.issue, workspaceId: result.meta.resolved.workspaceId }
  }

  public async readLinearAgentIssueWriteRecord(
    issueId: string,
    workspaceId: string,
    signal?: AbortSignal
  ): Promise<NonNullable<Awaited<ReturnType<typeof getLinearIssueByUuidForAgent>>>> {
    signal?.throwIfAborted()
    const issue = await readLinearWriteLookup(() =>
      getLinearIssueByUuidForAgent(issueId, workspaceId, signal)
    )
    if (!issue) {
      throw linearError('linear_issue_not_found', 'Linear issue was not found.')
    }
    return issue
  }

  protected notifyLinearLinkedIssueUpdated(
    workspaceId: string,
    identifier: string | readonly string[]
  ): void {
    void this.refreshLinearLinkedIssues(workspaceId, identifier).catch((error: unknown) => {
      console.warn('[linear] Linked issue refresh failed:', error)
    })
  }

  private async refreshLinearLinkedIssues(
    workspaceId: string,
    identifier: string | readonly string[]
  ): Promise<void> {
    const identifiers = typeof identifier === 'string' ? [identifier] : identifier
    const normalized = new Map(identifiers.map((value) => [value.toUpperCase(), value] as const))
    for (const worktree of await this.ports.listResolvedWorktrees()) {
      const linkedIdentifier = normalized.get((worktree.linkedLinearIssue ?? '').toUpperCase())
      if (!linkedIdentifier) {
        continue
      }
      const linkedWorkspaceId = worktree.linkedLinearIssueWorkspaceId ?? workspaceId
      if (linkedWorkspaceId !== workspaceId) {
        continue
      }
      this.ports.emitClientEvent({
        type: 'linearLinkedIssueUpdated',
        worktreeId: worktree.id,
        identifier: linkedIdentifier,
        workspaceId
      })
    }
  }

  private async resolveWorktreeForContainedPath(cwd: string): Promise<ResolvedWorktree | null> {
    const currentPath = resolve(cwd)
    let best: ResolvedWorktree | null = null
    for (const candidate of await this.ports.listResolvedWorktrees()) {
      // A local cwd never names another machine's checkout, even when the path text matches.
      if ((candidate.hostId ?? LOCAL_EXECUTION_HOST_ID) !== LOCAL_EXECUTION_HOST_ID) {
        continue
      }
      if (!isPathInsideOrEqual(candidate.path, currentPath)) {
        continue
      }
      if (!best || candidate.path.length > best.path.length) {
        best = candidate
      }
    }
    return best
  }
}

type LinearLinkedIssueUpdatedEvent = Extract<
  RuntimeClientEvent,
  { type: 'linearLinkedIssueUpdated' }
>
