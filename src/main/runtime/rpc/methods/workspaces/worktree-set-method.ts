import { WorktreeSet } from '../../../../../shared/rpc-contract/workspaces/worktree-params'
import { displayNameUpdatePinsLabel } from '../../../../../shared/worktree/metadata/display-name-provenance'
import {
  getWorkspaceStatusWarning,
  resolveWorkspaceStatusInput
} from '../../../../../shared/workspace/status/workspace-status-warning'
import { ownsHostReadMarks } from '../../../../bots/team-share/teammate-rules'
import { defineMethod } from '../../core'
import { assertHostAccountPinUpdates } from '../../../../providers/accounts/workspace-account-pin'
import { readWorkspaceAgents } from './agent-activity-methods'

export const WORKTREE_SET_METHOD = defineMethod({
  name: 'worktree.set',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
  params: WorktreeSet,
  handler: async (params, { runtime, callerScope, pairedDeviceId }) => {
    assertHostAccountPinUpdates(params)
    const readAt = Date.now()
    const acknowledgement =
      params.acknowledgeAttention === true && params.isUnread === false
        ? await runtime.parts.chats.workspaceChatRecords
            .attentionAcknowledgement(params.worktree)
            .catch((error: unknown) => {
              console.warn('[notifications] Could not capture workspace read boundary', error)
              return undefined
            })
        : undefined
    const handedOverBotOwner =
      pairedDeviceId &&
      callerScope?.kind !== 'bot-share' &&
      params.botOwner?.how === 'handed-over' &&
      params.botOwner.installationId !==
        (await runtime.parts.host.readStoreInstallationId().catch(() => undefined))
        ? params.botOwner
        : undefined
    const readStatuses = (): unknown => runtime.parts.commands.getUIState().workspaceStatuses
    const workspaceStatus = resolveWorkspaceStatusInput(params.workspaceStatus, readStatuses)
    const worktree = await runtime.parts.workspaces
      .updateManagedWorktreeMeta(
        params.worktree,
        {
          displayName: params.displayName?.trim(),
          ...(params.onlyIfNameAutomatic ? { onlyIfNameAutomatic: true } : {}),
          ...(params.firstAgentMessageRenameError === null
            ? { firstAgentMessageRenameError: null }
            : {}),
          ...(params.displayName !== undefined
            ? { displayNameIsPinned: displayNameUpdatePinsLabel(params.displayName) }
            : {}),
          linkedIssue: params.linkedIssue,
          linkedPR: params.linkedPR,
          suppressedGitHubPR: params.suppressedGitHubPR,
          linkedLinearIssue: params.linkedLinearIssue,
          linkedLinearIssueWorkspaceId: params.linkedLinearIssueWorkspaceId,
          linkedLinearIssueOrganizationUrlKey: params.linkedLinearIssueOrganizationUrlKey,
          linkedGitLabMR: params.linkedGitLabMR,
          linkedGitLabIssue: params.linkedGitLabIssue,
          linkedBitbucketPR: params.linkedBitbucketPR,
          linkedAzureDevOpsPR: params.linkedAzureDevOpsPR,
          linkedGiteaPR: params.linkedGiteaPR,
          linkedWorkItem: params.linkedWorkItem,
          linkedItems: params.linkedItems,
          ...(params.linkedItemsBase !== undefined
            ? { linkedItemsBase: params.linkedItemsBase }
            : {}),
          ...(params.linkedItemsSelectionChanged !== undefined
            ? { linkedItemsSelectionChanged: params.linkedItemsSelectionChanged }
            : {}),
          linkedTaskSourceContext: params.linkedTaskSourceContext,
          comment: params.comment,
          isArchived: params.isArchived,
          isUnread: params.isUnread,
          isPinned: params.isPinned,
          sortOrder: params.sortOrder,
          manualOrder: params.manualOrder,
          lastActivityAt: params.lastActivityAt,
          createdAt: params.createdAt,
          sparseDirectories: params.sparseDirectories,
          sparseBaseRef: params.sparseBaseRef,
          sparsePresetId: params.sparsePresetId,
          baseRef: params.baseRef,
          workspaceStatus,
          claudeAccountId: params.claudeAccountId,
          codexAccountId: params.codexAccountId,
          pushTarget: params.pushTarget,
          diffComments: params.diffComments,
          ...(params.diffCommentsBase !== undefined
            ? { diffCommentsBase: params.diffCommentsBase }
            : {}),
          ...(params.deliveredDiffCommentSnapshots !== undefined
            ? { deliveredDiffCommentSnapshots: params.deliveredDiffCommentSnapshots }
            : {}),
          mobileDiffReview: params.mobileDiffReview,
          mobileDiffReviewFileKey: params.mobileDiffReviewFileKey,
          ...(handedOverBotOwner ? { handedOverBotOwner } : {}),
          lineage:
            params.parentWorktree || params.crossStoreParent || params.noParent === true
              ? {
                  parentWorktree: params.parentWorktree,
                  matchFolderWorkspaces: params.matchFolderWorkspaces === true,
                  ...(params.crossStoreParent ? { crossStoreParent: params.crossStoreParent } : {}),
                  ...(params.crossStoreParentIsBotHome ? { crossStoreParentIsBotHome: true } : {}),
                  noParent: params.noParent === true,
                  ...(params.ifParentWorkspace !== undefined
                    ? { ifParentWorkspace: params.ifParentWorkspace }
                    : {}),
                  ...(params.takeBotOwnership ? { takeBotOwnership: true } : {})
                }
              : undefined
        },
        callerScope
      )
      .catch((error: unknown) => {
        // A moved chat's workspace has no row to write once its retained row is gone; the read still counts.
        if (
          acknowledgement &&
          runtime.parts.chatHost.structuredSessionLocations.isRowlessWslMovedWorkspace(
            params.worktree
          )
        ) {
          runtime.parts.events.acknowledgeOwnerAttention(acknowledgement, callerScope)
        }
        throw error
      })
    if (acknowledgement) {
      runtime.parts.events.acknowledgeOwnerAttention(acknowledgement, callerScope)
      if (ownsHostReadMarks(callerScope)) {
        await readWorkspaceAgents({ runtime, callerScope }, worktree, readAt).catch(
          (error: unknown) =>
            console.warn('[notifications] Could not read the agents of a workspace', error)
        )
      }
    }
    const warning = getWorkspaceStatusWarning(workspaceStatus, readStatuses)
    return { worktree, ...(warning ? { warnings: [warning] } : {}) }
  }
})
