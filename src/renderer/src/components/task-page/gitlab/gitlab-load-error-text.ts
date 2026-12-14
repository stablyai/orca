import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

export function gitLabLoadErrorText(error: unknown): string {
  return (
    readIpcErrorDetail(error) ??
    translate(
      'auto.components.TaskPage.gitlabLoadFailed',
      'Could not load GitLab work items. Refresh to try again.'
    )
  )
}
