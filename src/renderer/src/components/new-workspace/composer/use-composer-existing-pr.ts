import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ComposerCardProps } from '@/hooks/useComposerState'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { useAppStore } from '@/store'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { findComposerPrWorkspaces } from '@/lib/work-items/github/composer-pr-workspaces'
import { getProvenWorkspaceReferenceIdentity } from '../../../../../shared/workspace-attachments/workspace-reference-identity'
import { activateAndRevealWorktreeWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import {
  isCurrentTabWindowWorkspace,
  isWorkspaceOwnedByThisWindow,
  workspaceRefForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'

export function useComposerExistingPr(
  props: ComposerCardProps,
  onOpened: () => void,
  /** The item this composer opened to create from. */
  createFrom: ComposerCardProps['linkedWorkItem'] | undefined
) {
  const t = useTranslate()
  const { repoId, selectedRepoExecutionHostId: hostId, linkedWorkItem: item } = props
  const enabled =
    props.selectedRepoIsGit &&
    props.projectOptions.find((project) => project.id === props.selectedProjectId)?.kind !==
      'project-group' &&
    !props.selectedEphemeralVmRecipeId &&
    props.smartNameSelection?.kind === 'github-pr' &&
    item?.provider === 'github' &&
    item.type === 'pr' &&
    hostId
  const worktrees = useAppStoreEntry('worktreesByRepo', enabled ? repoId : null)
  const reference = useMemo(
    () => (enabled ? { ...item, provider: 'github' as const, type: 'pr' as const } : null),
    [enabled, item]
  )
  const identity = reference ? getProvenWorkspaceReferenceIdentity(reference) : undefined
  const createIdentity = createFrom
    ? getProvenWorkspaceReferenceIdentity({ ...createFrom, provider: 'github', type: 'pr' })
    : undefined
  // The choice to create is about the PR this opened with, not one picked afterwards.
  const context =
    identity && identity !== createIdentity ? JSON.stringify([repoId, hostId, identity]) : ''
  const candidates = useMemo(
    () =>
      context && hostId && reference
        ? findComposerPrWorkspaces(worktrees ?? [], repoId, hostId, reference)
        : [],
    [context, worktrees, repoId, hostId, reference]
  )
  const [choice, setChoice] = useState({
    context: '',
    offered: false,
    selected: '',
    createNew: false
  })
  const offered = candidates.length > 0
  if (choice.context !== context || (!choice.offered && offered)) {
    setChoice({
      context,
      offered,
      selected: candidates.length === 1 ? candidates[0].id : '',
      createNew: false
    })
  }
  const current = choice.context === context ? choice : { offered, selected: '', createNew: false }
  const opening = Boolean(context && current.offered && !current.createNew)
  const selected = candidates.find((candidate) => candidate.id === current.selected)
  const openKey = opening && selected ? JSON.stringify([context, selected.id]) : null
  const openContext = useRef<symbol | null>(null)
  useLayoutEffect(() => {
    openContext.current = openKey ? Symbol() : null
    return () => {
      openContext.current = null
    }
  }, [openKey])
  const select = (id: string): void =>
    setChoice((previous) => ({
      context,
      offered: true,
      createNew: id === 'new',
      selected: id === 'new' ? (previous.context === context ? previous.selected : '') : id
    }))
  const open = async (): Promise<void> => {
    if (!enabled || !reference || !opening || !selected) {
      return
    }
    // Recheck the selected identity at the action boundary; never create when an open goes stale.
    const findLive = () =>
      findComposerPrWorkspaces(
        selectWorktreesByRepo(useAppStore.getState())[repoId] ?? [],
        repoId,
        hostId,
        reference
      ).find((candidate) => candidate.id === selected.id)
    const live = findLive()
    if (!live) {
      toast.error(
        t(
          'workspace.existingPr.unavailable',
          'This workspace is no longer available. Choose another workspace or create a new one.'
        )
      )
      return
    }
    const requestContext = openContext.current
    let opened = false
    try {
      const ownedElsewhere =
        !isCurrentTabWindowWorkspace(live.id, hostId) &&
        !isWorkspaceOwnedByThisWindow(live.id, hostId)
      // Await delivery: a routed local activation also returns false on success.
      opened = ownedElsewhere
        ? (
            await window.api.ownership?.select(workspaceRefForRenderer(live.id, hostId), {
              focus: true
            })
          )?.ok === true
        : 'opened' in
          activateAndRevealWorktreeWithOutcome(live.id, {
            executionHostId: hostId,
            navigationIntent: 'user-open'
          })
    } catch {
      opened = false
    }
    if (openContext.current !== requestContext) {
      return
    }
    if (!opened || !findLive()) {
      toast.error(
        t(
          'auto.components.TaskPage.534a9c6017',
          'Unable to open the workspace attached to this pull request.'
        )
      )
      return
    }
    onOpened()
  }
  return {
    candidates,
    opening,
    selected,
    select,
    open,
    visible: Boolean(context && current.offered),
    hostId
  }
}

export type ComposerExistingPr = ReturnType<typeof useComposerExistingPr>
