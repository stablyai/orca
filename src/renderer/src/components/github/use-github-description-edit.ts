import { useCallback, useState } from 'react'
import type { GitHubDescriptionEdit } from '../../../../shared/work-items/issue-mutation-types'

/** What the host needs to tell others' text from ours: a refresh may bring newer text while the
 *  editor is open, and a failed save may still have reached GitHub. */
export function useGitHubDescriptionEdit() {
  const [descriptionEdit, setDescriptionEdit] = useState<GitHubDescriptionEdit>({})
  const startDescriptionEdit = useCallback(
    (baseBody: string) => setDescriptionEdit((prev) => ({ ...prev, baseBody })),
    []
  )
  const descriptionSaveFailed = useCallback(
    (attempt: string) =>
      setDescriptionEdit((prev) => ({
        ...prev,
        unconfirmedBodies: [
          ...(prev.unconfirmedBodies ?? []).filter((earlier) => earlier !== attempt),
          attempt
        ]
      })),
    []
  )
  const descriptionSaved = useCallback(() => setDescriptionEdit({}), [])
  return { descriptionEdit, startDescriptionEdit, descriptionSaveFailed, descriptionSaved }
}
