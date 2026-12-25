import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type { RepoSourceControlAiOverrides } from '../../../../../../shared/source-control/ai/settings/source-control-ai-settings-types'
import type { SourceControlActionId } from '../../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import { liftActionPermissionArgs } from '../../../../../../shared/source-control/ai/recipes/source-control-action-permission-lift'
import {
  clearActionTextDraftIfUnchanged,
  hasOwnActionOverride,
  withRepoAiActionMode,
  withRepoAiActionRecipeText
} from './repository-source-control-ai-draft'
import {
  readActionRecipeTextDraft,
  type ActionRecipeTextDraft
} from './repository-source-control-ai-recipe-text'
import type { createRepoAiPersistQueue } from './repository-source-control-ai-persist-queue'

export type SaveRepositoryAiActionRecipeTextDeps = {
  settings: Pick<GlobalSettings, 'sourceControlAi' | 'commitMessageAi' | 'defaultTuiAgent'> | null
  actionTextDrafts: Partial<Record<SourceControlActionId, ActionRecipeTextDraft>>
  actionDirtyById: Record<SourceControlActionId, boolean>
  savingActionIds: Partial<Record<SourceControlActionId, boolean>>
  immediateRepoAiRef: MutableRefObject<RepoSourceControlAiOverrides>
  queueRef: MutableRefObject<ReturnType<typeof createRepoAiPersistQueue>>
  repoIdRef: MutableRefObject<string>
  mountedRef: MutableRefObject<boolean>
  pendingWritesRef: MutableRefObject<number>
  beginWrite: () => string
  commitImmediate: (next: RepoSourceControlAiOverrides) => void
  setSavingActionIds: Dispatch<SetStateAction<Partial<Record<SourceControlActionId, boolean>>>>
  setActionTextDrafts: Dispatch<
    SetStateAction<Partial<Record<SourceControlActionId, ActionRecipeTextDraft>>>
  >
}

/** Save one action's template/arguments draft, clearing it only if it was unchanged while saving. */
export async function saveRepositoryAiActionRecipeText(
  actionId: SourceControlActionId,
  deps: SaveRepositoryAiActionRecipeTextDeps
): Promise<void> {
  const {
    settings,
    actionTextDrafts,
    actionDirtyById,
    savingActionIds,
    immediateRepoAiRef,
    queueRef,
    repoIdRef,
    mountedRef,
    pendingWritesRef,
    beginWrite,
    commitImmediate,
    setSavingActionIds,
    setActionTextDrafts
  } = deps
  if (!actionDirtyById[actionId] || savingActionIds[actionId]) {
    return
  }
  const draft = liftActionPermissionArgs(
    {
      ...(actionTextDrafts[actionId] ??
        readActionRecipeTextDraft(immediateRepoAiRef.current, actionId)),
      agentId: immediateRepoAiRef.current.actionOverrides?.[actionId]?.agentId
    },
    true,
    actionId
  )
  setSavingActionIds((current) => ({ ...current, [actionId]: true }))
  const repoIdForWrite = beginWrite()
  try {
    const ok = await queueRef.current.persistTransform((base) => {
      let next = base
      if (!hasOwnActionOverride(next.actionOverrides, actionId)) {
        next = withRepoAiActionMode(next, settings, actionId, 'override')
      }
      return withRepoAiActionRecipeText(next, settings, actionId, draft, repoIdForWrite)
    })
    if (repoIdRef.current !== repoIdForWrite || !mountedRef.current || !ok) {
      return
    }
    // Built outside a state updater: replaying the menu edits reads the store's current settings.
    commitImmediate(
      withRepoAiActionRecipeText(
        immediateRepoAiRef.current,
        settings,
        actionId,
        draft,
        repoIdForWrite
      )
    )
    setActionTextDrafts((current) =>
      clearActionTextDraftIfUnchanged(current, actionId, actionTextDrafts[actionId] ?? draft)
    )
  } finally {
    pendingWritesRef.current = Math.max(0, pendingWritesRef.current - 1)
    if (mountedRef.current && repoIdRef.current === repoIdForWrite) {
      setSavingActionIds((current) => ({ ...current, [actionId]: false }))
    }
  }
}

/** Drop one action's template/arguments draft, leaving the persisted recipe untouched. */
export function discardRepositoryAiActionRecipeText(
  setActionTextDrafts: Dispatch<
    SetStateAction<Partial<Record<SourceControlActionId, ActionRecipeTextDraft>>>
  >,
  actionId: SourceControlActionId
): void {
  setActionTextDrafts((current) => {
    const { [actionId]: _removed, ...rest } = current
    return rest
  })
}
