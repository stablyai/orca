import { useEffect } from 'react'
import { linearConnectionOf, type LinearConnectionChoice } from '#shared/linear/connection-choice'
import type { LinearIssue } from '#shared/linear/issue-types'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import { appStoreActions } from '@/store/actions'
import { consumeLinearIssueRead } from '@/store/slices/linear/linear-issue-read-lifecycle'

/** Back and Forward restore an issue as the earlier connection read it; this reads it again. */
export function useRestoredLinearIssueRead(
  restored: { fallback: LinearIssue | null; canFloat: boolean; request: object } | null,
  connection: LinearConnectionChoice | null,
  sourceContext: TaskSourceContext | null,
  select: (
    issue: LinearIssue,
    options: { allowOutsideList: boolean; expectedSelection: object }
  ) => void
): void {
  useEffect(() => {
    if (!restored?.fallback) {
      return
    }
    const { fallback, canFloat, request } = restored
    const leaving = new AbortController()
    void consumeLinearIssueRead(
      appStoreActions.fetchLinearIssue(fallback.id, fallback.workspaceId, {
        sourceContext,
        force: true
      }),
      undefined,
      (issue) => {
        if (issue && linearConnectionOf(issue) === connection) {
          select(issue, { allowOutsideList: canFloat, expectedSelection: request })
        }
      },
      leaving.signal
    )
    return () => leaving.abort()
  }, [restored, connection, sourceContext, select])
}
