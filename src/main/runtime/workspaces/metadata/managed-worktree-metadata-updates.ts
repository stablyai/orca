import {
  updateRuntimeManagedWorktreeMetadata,
  type RuntimeManagedWorktreeMetadataPorts
} from './runtime-managed-worktree-metadata'
import type { RequestedWorktreeMetadata } from './requested-worktree-metadata'
import { releaseBotHomeOwners } from './release-bot-home-owners'
import type { WorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { folderWorkspaceKey, parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeGitTarget } from '../../integrations/git/runtime-git-command-target'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { ownsHostReadMarks } from '../../../bots/team-share/teammate-rules'
import type { RpcCallerScope } from '../../rpc/callers/rpc-caller-scope'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { getGitCurrentBranchName } from '#shared/git/refs/git-current-branch'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { gitReadOptionsForWorktree } from '../../../git/command-runner/git-runtime-options'
import { pushTargetWithLocalBranch } from '../../../git/remotes/worktree-push-target-ownership'
import { HOSTED_REVIEW_LINK_KEYS } from '#shared/worktree/hosted-review/hosted-review-links'
import { assertRuntimeReadWslDistroRunning } from '../../integrations/git/runtime-wsl-background-read-gate'

type ManagedWorktreeMetadataUpdatesHost = {
  getStore(): RuntimeStore | null
  requireStore(): RuntimeStore
  resolveFolderWorkspace(selector: string): FolderWorkspace | null
  resolveGitTarget(selector: string): Promise<RuntimeGitTarget>
  notifyFolderWorkspaceChanged(): void
}

/** Writes what a workspace's record says about it: its details, its parent and the bot that owns it. */
export class ManagedWorktreeMetadataUpdates {
  constructor(
    private readonly host: ManagedWorktreeMetadataUpdatesHost,
    private readonly ports: RuntimeManagedWorktreeMetadataPorts
  ) {}

  private get store(): RuntimeStore | null {
    return this.host.getStore()
  }

  /** A teammate's write leaves the owner's unread mark (rule 6). */
  async update(
    worktreeSelector: string,
    requested: RequestedWorktreeMetadata,
    writer: RpcCallerScope | undefined,
    options?: { beforeCommit?: () => void; afterCommit?: () => void }
  ) {
    if (!this.store) {
      throw new Error('runtime_unavailable')
    }
    // A teammate cannot mark notes as the host's AI findings or strip that mark from them.
    const updates = ownsHostReadMarks(writer)
      ? requested
      : {
          ...requested,
          isUnread: undefined,
          ...(requested.diffComments ? { keepStoredReviewTags: true as const } : {})
        }
    // A folder workspace takes its workspace link and its read state; other fields stay git-only as before.
    const { lineage, handedOverBotOwner, ...rest } = updates
    const { isUnread, ...gitOnly } = rest
    const folder =
      (lineage?.noParent === true || handedOverBotOwner !== undefined || isUnread !== undefined) &&
      Object.values(gitOnly).every((value) => value === undefined)
        ? this.host.resolveFolderWorkspace(worktreeSelector)
        : null
    if (folder) {
      if (isUnread !== undefined) {
        this.store.updateFolderWorkspace(folder.id, { isUnread })
      }
      if (lineage?.noParent === true) {
        const folderKey = folderWorkspaceKey(folder.id)
        this.store.removeWorkspaceLineage((link) => link.childWorkspaceKey === folderKey)
        this.store.removeCrossStoreWorkspaceLineage((link) => link.childWorkspaceKey === folderKey)
        if (!handedOverBotOwner) {
          this.store.updateFolderWorkspace(folder.id, { botOwner: undefined })
        }
      }
      if (handedOverBotOwner) {
        const { placement: _placement, released: _released, ...stamp } = handedOverBotOwner
        this.store.updateFolderWorkspace(folder.id, {
          botOwner: { ...stamp, how: 'handed-over' }
        })
      }
      this.ports.invalidateResolved()
      this.host.notifyFolderWorkspaceChanged()
      return this.ports.showWorktree(worktreeSelector)
    }
    let nextUpdates = updates
    let currentBranch: string | null = null
    if (updates.pushTarget && !updates.pushTarget.localBranchName) {
      currentBranch = await this.readCurrentBranch(worktreeSelector)
      if (currentBranch) {
        nextUpdates = {
          ...updates,
          pushTarget: pushTargetWithLocalBranch(updates.pushTarget, currentBranch)
        }
      }
    } else if (
      updates.pushTarget === undefined &&
      HOSTED_REVIEW_LINK_KEYS.some((key) => updates[key] != null)
    ) {
      // The listed branch can predate a terminal checkout.
      currentBranch = await this.readCurrentBranch(
        worktreeSelector,
        ({ worktree }) => !!worktree.pushTarget?.localBranchName
      )
    }
    return updateRuntimeManagedWorktreeMetadata({
      selector: worktreeSelector,
      updates: nextUpdates,
      currentBranch,
      store: this.store,
      ...(options?.beforeCommit ? { beforeCommit: options.beforeCommit } : {}),
      ...(options?.afterCommit ? { afterCommit: options.afterCommit } : {}),
      ports: this.ports
    })
  }

  private async readCurrentBranch(
    worktreeSelector: string,
    isNeeded: (target: RuntimeGitTarget) => boolean = () => true
  ): Promise<string | null> {
    const target = await this.host.resolveGitTarget(worktreeSelector).catch(() => null)
    if (!target || !isNeeded(target)) {
      return null
    }
    if (target.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
      return target.worktree.branch
    }
    return assertRuntimeReadWslDistroRunning(target, target.localGitOptions?.wslDistro)
      .then(() =>
        getGitCurrentBranchName((args) =>
          gitExecFileAsync(
            args,
            gitReadOptionsForWorktree(target.worktree.path, target.localGitOptions)
          )
        )
      )
      .catch(() => null)
  }

  /** Drops every link and releases durable botOwner stamps under a deleted bot's home on this host. */
  releaseBotHome(
    botHomeKey: WorkspaceKey,
    homeInstallationId?: string,
    botId?: string,
    options?: { remote?: boolean }
  ): { released: number } {
    const store = this.host.requireStore()
    const releasedLineage = [
      ...store.removeWorkspaceLineage((lineage) => lineage.parentWorkspaceKey === botHomeKey),
      ...(homeInstallationId
        ? store.removeCrossStoreWorkspaceLineage(
            ({ parent }) =>
              parent.workspaceKey === botHomeKey && parent.installationId === homeInstallationId
          )
        : [])
    ]
    const releasedKeys = new Set<string>(releasedLineage)
    for (const key of releaseBotHomeOwners({
      store,
      homeInstallationId,
      botId,
      remote: options?.remote
    })) {
      releasedKeys.add(key)
    }
    if (releasedKeys.size === 0) {
      return { released: 0 }
    }
    this.ports.invalidateResolved()
    this.host.notifyFolderWorkspaceChanged()
    const repoIds = new Set(
      [...releasedKeys].flatMap((key) => {
        const parsed = parseWorkspaceKey(key)
        return parsed?.type === 'worktree' ? [getRepoIdFromWorktreeId(parsed.worktreeId)] : []
      })
    )
    for (const repoId of repoIds) {
      this.ports.notifyChanged(repoId)
    }
    return { released: releasedKeys.size }
  }
}
