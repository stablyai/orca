import { toast } from 'sonner'
import { taskProviderErrorText } from '@/lib/work-items/task-provider-error-copy'
import { linearStatusForTarget } from '@/runtime/linear/runtime-linear-client'
import { useAppStore } from '@/store'
import { getLinearMutationGeneration } from '@/store/slices/linear/linear-slice-request-state'
import type { LinearReadScope } from '@/store/slices/linear/linear-slice-scope'

export async function closeSignedOutLinearIssue(
  scope: LinearReadScope,
  issueId: string,
  isCurrent: () => boolean
): Promise<void> {
  const mutation = getLinearMutationGeneration()
  const status = await linearStatusForTarget(scope.target).catch(() => null)
  if (
    status?.connected !== false ||
    mutation !== getLinearMutationGeneration() ||
    !isCurrent() ||
    useAppStore.getState().taskPageData.openLinearIssue?.id !== issueId ||
    // Don't close over an edit in progress: unlike the title, the description is not saved on close.
    document.activeElement?.matches('.linear-issue-markdown-editor [contenteditable="true"]')
  ) {
    return
  }
  useAppStore.setState(({ taskPageData }) => ({
    taskPageData: {
      ...taskPageData,
      openLinearIssue: undefined,
      openLinearSourceContext: undefined
    }
  }))
  toast.error(taskProviderErrorText(undefined, 'linear.notConnected'))
}
