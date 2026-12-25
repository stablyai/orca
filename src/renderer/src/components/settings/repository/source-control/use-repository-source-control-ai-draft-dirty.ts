import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { RepoSourceControlAiOverrides } from '../../../../../../shared/source-control/ai/settings/source-control-ai-settings-types'
import type { SourceControlActionId } from '../../../../../../shared/source-control/ai/recipes/source-control-ai-actions'

/** A template/arguments draft or an uncommitted custom agent command still needs Save. */
export function isRepositoryAiDraftDirty(
  persistedRepoAi: RepoSourceControlAiOverrides,
  customCommandDraft: string | null,
  actionDirtyById: Record<SourceControlActionId, boolean>
): boolean {
  const customCommandValue =
    customCommandDraft === null
      ? persistedRepoAi.customAgentCommand
      : customCommandDraft.trim().length === 0
        ? undefined
        : customCommandDraft
  return (
    customCommandValue !== persistedRepoAi.customAgentCommand ||
    Object.values(actionDirtyById).some(Boolean)
  )
}

/** An approved Settings discard drops the repository draft text it was asked about. */
export function useRepositoryAiDiscardReset(
  discardSignal: number | undefined,
  reset: () => void
): void {
  const [seenDiscardSignal, setSeenDiscardSignal] = useState(discardSignal)
  if (seenDiscardSignal !== discardSignal) {
    setSeenDiscardSignal(discardSignal)
    reset()
  }
}

/** Reports unsaved repository AI drafts; an unmounting pane stops reporting so stale dirt cannot linger. */
export function useRepositorySourceControlAiDraftDirty(
  dirty: boolean,
  onDirtyChange?: (dirty: boolean) => void
): void {
  const onDirtyChangeRef = useRef(onDirtyChange)
  useLayoutEffect(() => {
    onDirtyChangeRef.current = onDirtyChange
  })
  useLayoutEffect(() => {
    onDirtyChangeRef.current?.(dirty)
  }, [dirty])
  useEffect(
    () => () => {
      onDirtyChangeRef.current?.(false)
    },
    []
  )
}
