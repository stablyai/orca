import { useMemo, useState } from 'react'
import type { ComposerCardProps } from '@/hooks/useComposerState'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { useAppStore } from '@/store'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { findComposerPrWorkspaces } from '@/lib/work-items/github/composer-pr-workspaces'
import { getProvenWorkspaceReferenceIdentity } from '../../../../../shared/workspace-attachments/workspace-reference-identity'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'

export function useComposerExistingPr(
  props: ComposerCardProps,
  onOpened: () => void,
  preferNew: boolean
) {
  const t = useTranslate()
  const { repoId, selectedRepoExecutionHostId: hostId, linkedWorkItem: item } = props
  const enabled =
    !preferNew &&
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
  const context = identity ? JSON.stringify([repoId, hostId, identity]) : ''
  const candidates = useMemo(
    () =>
      hostId && reference
        ? findComposerPrWorkspaces(worktrees ?? [], repoId, hostId, reference)
        : [],
    [worktrees, repoId, hostId, reference]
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
  const select = (id: string): void =>
    setChoice((previous) => ({
      context,
      offered: true,
      createNew: id === 'new',
      selected: id === 'new' ? (previous.context === context ? previous.selected : '') : id
    }))
  const open = (): void => {
    if (!enabled || !reference || !opening || !selected) {
      return
    }
    // Recheck the selected identity at the action boundary; never create when an open goes stale.
    const live = findComposerPrWorkspaces(
      selectWorktreesByRepo(useAppStore.getState())[repoId] ?? [],
      repoId,
      hostId,
      reference
    ).find((candidate) => candidate.id === selected.id)
    if (
      !live ||
      activateAndRevealWorktree(live.id, {
        executionHostId: hostId,
        // Keep existing surfaces instead of seeding the create picker's agent or setup.
        providesInitialSurface: true
      }) === false
    ) {
      toast.error(
        t(
          'workspace.existingPr.unavailable',
          'This workspace is no longer available. Choose another workspace or create a new one.'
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
