import type { ExternalToast } from 'sonner'
import type { GitHubCreateIssueFields } from '#shared/work-items/issue-mutation-types'
import { getIntlLocaleForCopy, translate } from '@/i18n/i18n'

function nameList(names: string[], sentenceKey: string): string {
  return new Intl.ListFormat(getIntlLocaleForCopy(sentenceKey), { type: 'conjunction' }).format(
    names
  )
}

/** Names every dropped label and assignee, because the cleared form no longer shows them. */
export function issueFieldsNotAppliedNotice(
  { labels = [], assignees = [] }: GitHubCreateIssueFields,
  bodySaveWarning?: string
): Pick<ExternalToast, 'description' | 'classNames' | 'duration'> {
  const lines = [
    bodySaveWarning,
    labels.length > 0 &&
      translate(
        'components.taskPage.newGitHubIssue.labelsNotAdded',
        'Labels not added: {{labels}}',
        { labels: nameList(labels, 'components.taskPage.newGitHubIssue.labelsNotAdded') }
      ),
    assignees.length > 0 &&
      translate(
        'components.taskPage.newGitHubIssue.assigneesNotAdded',
        'Assignees not added: {{assignees}}',
        { assignees: nameList(assignees, 'components.taskPage.newGitHubIssue.assigneesNotAdded') }
      ),
    translate(
      'components.taskPage.newGitHubIssue.notAddedReason',
      'You may not have permission to add them in this repository.'
    )
  ]
  return {
    description: lines.filter(Boolean).join('\n'),
    // An issue can have 100 labels; keep the buttons on screen.
    classNames: { description: 'max-h-[50vh] overflow-y-auto whitespace-pre-wrap break-words' },
    duration: Infinity
  }
}
