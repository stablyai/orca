import { isWorktreeRetiredByRemoval } from '#shared/worktree/removal/removal-visibility'
import { pickerRepos } from '#shared/project/catalog/hidden-projects'
import { worktreeMatchesGitHubNumber } from '@/lib/work-items/github/github-work-item-workspace-attachment'
import { getPaletteWorktreeExecutionHostId } from '@/lib/workspace/search/palette-repo-resolution'
import { findRepoForHost } from '@/store/repos/repo-host-identity'
import {
  parseGitHubIssueOrPRLink,
  parseGitHubIssueOrPRNumber
} from '#shared/github/repositories/links'
import { getLinkedWorkItemWorkspaceName } from '#shared/workspace/naming/workspace-name'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'
import type { WorktreeJumpPaletteCreateWorktreeInput } from './worktree-jump-palette-create-worktree-input'
import { lookupGitHubWorkItemForSource } from '@/lib/work-items/github/github-work-item-source-lookup'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { selectActivityInboxEnabled } from '@/lib/activity-center-enabled'
import { queueWorkspaceActivationTerminalFocus } from '@/lib/workspace/activation/workspace-activation-terminal-focus'
import { useAppStore } from '@/store/index'
import { isGitRepoKind } from '#shared/repository/repo-kind'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import {
  buildTaskSourceContextFromRepo,
  type TaskSourceContext
} from '#shared/work-items/task-source-context'
import { buildLinearIssueComposerData } from '@/lib/work-items/linear/linear-linked-work-item'
import {
  getComposerActionableHostIds,
  resolveGitHubWorkItemComposerStartTarget
} from '@/lib/work-items/github/github-issue-start-target'
import {
  CREATE_WORKTREE_ITEM_ID,
  isWorktreePaletteCreateActivationAllowed
} from '@/lib/workspace/search/worktrees/worktree-palette-create-action'

function buildGitHubWorkItemComposerModalData(args: {
  item: GitHubWorkItem
  fallbackRepoId?: string | null
  sourceContext?: TaskSourceContext | null
}): { modalData: Record<string, unknown>; targetRepoId: string | undefined } {
  const { item, fallbackRepoId, sourceContext } = args
  const fallbackRepoIdStr = fallbackRepoId ?? undefined
  const originRepoId = fallbackRepoIdStr ?? item.repoId ?? ''
  const linkedWorkItem: LinkedWorkItemSummary = {
    provider: 'github',
    type: item.type,
    number: item.number,
    title: item.title,
    url: item.url,
    ...(item.repoId || fallbackRepoIdStr ? { repoId: item.repoId || fallbackRepoIdStr } : {})
  }
  const state = useAppStore.getState()
  const startTarget = resolveGitHubWorkItemComposerStartTarget({
    item: {
      type: item.type,
      number: item.number,
      repoId: originRepoId,
      repoHostId: sourceContext?.hostId,
      url: item.url
    },
    repos: state.repos,
    projectHostSetups: state.projectHostSetups,
    settings: state.settings,
    actionableHostIds: getComposerActionableHostIds(state)
  })
  const targetRepoId = startTarget.initialRepoId || fallbackRepoIdStr
  return {
    targetRepoId,
    modalData: {
      prefilledName: getLinkedWorkItemWorkspaceName(linkedWorkItem).seedName,
      linkedWorkItem,
      initialGitHubWorkItem: item,
      ...(targetRepoId ? { initialRepoId: targetRepoId } : {}),
      ...(startTarget.initialWorkspaceTarget
        ? { initialWorkspaceTarget: startTarget.initialWorkspaceTarget }
        : {}),
      ...(sourceContext ? { taskSourceContext: sourceContext } : {})
    }
  }
}

export function createWorktreeJumpPaletteWorktreeHandler({
  workspaces,
  openSession,
  dismissForSelection,
  createLookupGuard,
  createWorktreeName,
  currentGitHubWorkItemPreview,
  focusFallbackSurface,
  githubLookupRef,
  liveQueryRef,
  linearIssueUrlIntent,
  linearLookupRef,
  openModal,
  pendingShortcodes,
  prefetchCreateWorkspaceBaseForComposer,
  preserveCreateLookupOnCloseRef,
  recordFeatureInteraction,
  repoMap,
  explicitSelectionRef,
  taskSourceUrl,
  taskUrlCreatePreview
}: WorktreeJumpPaletteCreateWorktreeInput): () => void {
  return () => {
    const trimmed = createWorktreeName.trim()
    const isCurrent = (): boolean => {
      const { activeModal, modalData } = useAppStore.getState()
      return (
        activeModal === 'worktree-palette' &&
        modalData === openSession &&
        liveQueryRef.current.trim() === trimmed
      )
    }
    if (!isCurrent()) {
      return
    }
    if (
      !isWorktreePaletteCreateActivationAllowed({
        hasTaskUrlIntent: taskSourceUrl !== null,
        selectionMovedByUser:
          explicitSelectionRef.current?.query === liveQueryRef.current &&
          explicitSelectionRef.current.itemId === CREATE_WORKTREE_ITEM_ID
      })
    ) {
      return
    }
    const ghLink = parseGitHubIssueOrPRLink(trimmed)
    const ghNumber = parseGitHubIssueOrPRNumber(trimmed)
    const openComposer = (data: Record<string, unknown>): void => {
      prefetchCreateWorkspaceBaseForComposer(
        typeof data.initialRepoId === 'string' ? data.initialRepoId : undefined
      )
      dismissForSelection()
      recordFeatureInteraction('cmd-j-create-workspace')
      queueMicrotask(() => {
        if (useAppStore.getState().activeModal === 'none') {
          openModal('new-workspace-composer', { ...data, telemetrySource: 'command_palette' })
        }
      })
    }

    if (linearIssueUrlIntent) {
      const lookup = linearLookupRef.current
      if (!lookup || lookup.query !== trimmed) {
        return
      }
      const lease = lookup.lease
      let unsubscribe = () => {}
      const schedule = () => {
        const view = lease.currentView()
        if (view.kind === 'abandoned') {
          unsubscribe()
          return
        }
        if (view.kind === 'loading') {
          return
        }
        queueMicrotask(() => {
          lease.commit(view, false, (_, preview) => {
            if (!preview || linearLookupRef.current !== lookup || !isCurrent()) {
              return false
            }
            const data = preview.issue
              ? {
                  ...buildLinearIssueComposerData(preview.issue, preview.sourceContext),
                  ...(preview.initialRepoId ? { initialRepoId: preview.initialRepoId } : {})
                }
              : preview.initialRepoId
                ? { prefilledName: trimmed, initialRepoId: preview.initialRepoId }
                : { prefilledName: trimmed }
            unsubscribe()
            prefetchCreateWorkspaceBaseForComposer(
              typeof data.initialRepoId === 'string' ? data.initialRepoId : undefined
            )
            dismissForSelection()
            recordFeatureInteraction('cmd-j-create-workspace')
            openModal('new-workspace-composer', { ...data, telemetrySource: 'command_palette' })
            return true
          })
        })
      }
      unsubscribe = lease.subscribe(schedule)
      schedule()
      return
    }

    if (ghLink) {
      const lookup = githubLookupRef.current
      const resolve = async (): Promise<void> => {
        const preview = currentGitHubWorkItemPreview?.loading
          ? await lookup?.promise
          : (currentGitHubWorkItemPreview ?? (await lookup?.promise))
        if (
          !preview ||
          lookup?.query !== trimmed ||
          githubLookupRef.current !== lookup ||
          !isCurrent()
        ) {
          return
        }
        const item = preview.item
        if (item) {
          const { modalData } = buildGitHubWorkItemComposerModalData({
            item,
            fallbackRepoId: preview.initialRepoId,
            sourceContext: preview.sourceContext
          })
          openComposer(modalData)
        } else {
          openComposer({
            prefilledName: trimmed,
            ...(preview.initialRepoId ? { initialRepoId: preview.initialRepoId } : {})
          })
        }
      }
      void resolve()
      return
    }

    if (taskUrlCreatePreview) {
      const state = useAppStore.getState()
      const eligibleRepos = pickerRepos(state.repos).filter((repo) => isGitRepoKind(repo))
      const repo =
        (state.activeRepoId &&
          eligibleRepos.find((candidate) => candidate.id === state.activeRepoId)) ||
        eligibleRepos[0]
      openComposer(
        repo ? { prefilledName: trimmed, initialRepoId: repo.id } : { prefilledName: trimmed }
      )
      return
    }

    if (ghNumber !== null) {
      const state = useAppStore.getState()
      const matches = workspaces.filter(
        (worktree) =>
          !worktree.isArchived &&
          !isWorktreeRetiredByRemoval(worktree) &&
          worktreeMatchesGitHubNumber(
            worktree,
            ghNumber,
            findRepoForHost(state.repos, worktree.repoId, {
              hostId: getPaletteWorktreeExecutionHostId(worktree),
              settings: state.settings
            }) ?? undefined
          )
      )
      const activeMatch =
        matches.find((worktree) => worktree.repoId === state.activeRepoId) ?? matches[0]
      if (activeMatch) {
        const executionHostId = getPaletteWorktreeExecutionHostId(activeMatch)
        const activation = activateAndRevealWorkspace(activeMatch.id, {
          showWorkspaceList: selectActivityInboxEnabled(state),
          ...(executionHostId ? { executionHostId } : {})
        })
        if (!activation) {
          return
        }
        dismissForSelection()
        if (!queueWorkspaceActivationTerminalFocus(activeMatch.id, activation)) {
          focusFallbackSurface()
        }
        recordFeatureInteraction('cmd-j-workspace-open')
        return
      }
      const repo =
        (state.activeRepoId ? (repoMap.get(state.activeRepoId) ?? null) : null) ||
        pickerRepos(state.repos).find((candidate) => isGitRepoKind(candidate))
      if (!repo || !isGitRepoKind(repo)) {
        openComposer({ prefilledName: trimmed })
        return
      }
      prefetchCreateWorkspaceBaseForComposer(repo.id)
      const sourceContext = buildTaskSourceContextFromRepo({
        provider: 'github',
        projectId: repo.id,
        repo
      })
      const token = createLookupGuard.start()
      preserveCreateLookupOnCloseRef.current = true
      recordFeatureInteraction('cmd-j-create-workspace')
      dismissForSelection()
      const closedModalData = useAppStore.getState().modalData
      void lookupGitHubWorkItemForSource({
        repoPath: repo.path,
        repoId: repo.id,
        sourceContext,
        number: ghNumber,
        wakeWslDistro: true
      })
        .catch(() => null)
        .then((item) => {
          queueMicrotask(() => {
            const latestState = useAppStore.getState()
            if (
              latestState.activeModal !== 'none' ||
              latestState.modalData !== closedModalData ||
              !createLookupGuard.isCurrent(token)
            ) {
              return
            }
            if (!item) {
              openModal('new-workspace-composer', {
                initialRepoId: repo.id,
                prefilledName: trimmed,
                telemetrySource: 'command_palette'
              })
              return
            }
            const { modalData, targetRepoId } = buildGitHubWorkItemComposerModalData({
              item,
              fallbackRepoId: repo.id,
              sourceContext
            })
            if (targetRepoId && targetRepoId !== repo.id) {
              prefetchCreateWorkspaceBaseForComposer(targetRepoId)
            }
            openModal('new-workspace-composer', {
              ...modalData,
              telemetrySource: 'command_palette'
            })
          })
        })
      return
    }
    openComposer(
      trimmed
        ? { prefilledName: trimmed, prefilledNameShortcodes: pendingShortcodes.carryTo(trimmed) }
        : { startsWorkspace: true }
    )
  }
}
