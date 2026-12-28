import { useAppStore } from '@/store/index'
import {
  resolveJiraTitleMaxLength,
  type WorkspaceSeedNameOptions
} from '../../../../../shared/workspace/naming/workspace-name'

export function getJiraIssueKeyCasingSeedOptions(): WorkspaceSeedNameOptions {
  const { settings } = useAppStore.getState()
  return {
    jiraIssueKeyCasing: settings?.jiraIssueKeyCasing,
    jiraIssueTitleMaxLength: resolveJiraTitleMaxLength(settings?.jiraIssueTitleMaxLength)
  }
}
