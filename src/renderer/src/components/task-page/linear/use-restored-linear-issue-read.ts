import { useEffect } from 'react'
import { toast } from 'sonner'
import { linearConnectionOf, type LinearConnectionChoice } from '#shared/linear/connection-choice'
import type { LinearIssue } from '#shared/linear/issue-types'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import { useTranslate } from '@/i18n/use-translate'
import { taskProviderErrorText } from '@/lib/work-items/task-provider-error-copy'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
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
  const t = useTranslate()
  useEffect(() => {
    if (!restored?.fallback) {
      return
    }
    const { fallback, canFloat, request } = restored
    const leaving = new AbortController()
    let shown: string | number | undefined
    const report = (reason?: string): void => {
      if (!leaving.signal.aborted) {
        shown = toast.error(
          t('taskProviders.linear.restoredIssueFailed', "Couldn't open {{issue}}.", {
            issue: fallback.identifier
          }),
          { description: reason, action: { label: t('common.retry', 'Retry'), onClick: read } }
        )
      }
    }
    const read = (): void =>
      void consumeLinearIssueRead(
        appStoreActions.fetchLinearIssue(fallback.id, fallback.workspaceId, {
          sourceContext,
          force: true,
          rejectCredentialError: true
        }),
        undefined,
        (issue) => {
          if (!issue) {
            report(
              t(
                'taskProviders.linear.restoredIssueMissing',
                'The current Linear connection cannot find it.'
              )
            )
          } else if (linearConnectionOf(issue) === connection) {
            select(issue, { allowOutsideList: canFloat, expectedSelection: request })
          }
        },
        leaving.signal
      ).catch((error) => report(taskProviderErrorText(readIpcErrorDetail(error))))
    read()
    return () => {
      leaving.abort()
      if (shown !== undefined) {
        toast.dismiss(shown)
      }
    }
  }, [restored, connection, sourceContext, select, t])
}
