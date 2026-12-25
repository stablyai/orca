import { useLayoutEffect, type RefObject } from 'react'
import {
  GitHubDescriptionConflict,
  updateWorkItemBody,
  type WorkItemBodyUpdate
} from './github-work-item-edit-mutations'

/** Keeps the text an open edit started from, whatever a refresh brings meanwhile. */
export function useBodyEditStart(
  startRef: RefObject<string>,
  setNewerBody: (body: string | null) => void,
  body: string,
  editing: boolean
): void {
  useLayoutEffect(() => {
    if (!editing) {
      startRef.current = body
      setNewerBody(null)
    }
  }, [body, editing, setNewerBody, startRef])
}

export async function saveBodyEdit(
  update: WorkItemBodyUpdate,
  startRef: RefObject<string>,
  setNewerBody: (body: string | null) => void
): ReturnType<typeof updateWorkItemBody> {
  try {
    return await updateWorkItemBody({ ...update, baseBody: startRef.current })
  } catch (err) {
    if (err instanceof GitHubDescriptionConflict) {
      // The newer text is on screen from here on, so the next save may replace it.
      startRef.current = err.currentBody
      setNewerBody(err.currentBody)
    }
    throw err
  }
}
