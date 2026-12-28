import { useCallback, useMemo } from 'react'
import { Clipboard, ExternalLink, GitBranch } from 'lucide-react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type {
  JiraIssue,
  JiraIssueUpdate,
  JiraMutationResult
} from '../../../../../../shared/jira/jira-types'
import {
  applyJiraIssueKeyCasing,
  removeIntraWordApostrophes,
  resolveJiraTitleMaxLength,
  stripLeadingJiraKey,
  truncateJiraTitleSlug
} from '../../../../../../shared/workspace/naming/workspace-name'
import type { WorkspaceSeedNameOptions } from '../../../../../../shared/workspace/naming/workspace-name'
import { foldLatinAccents } from '../../../../../../shared/text/latin-accent-folding'
import { getJiraIssueKeyCasingSeedOptions } from '@/lib/work-items/jira/jira-issue-key-casing'
import { buildJiraIssuePrompt } from '../creation/jira-prompt-templates'
import {
  issueCopiedMessage,
  issueCopyFailedMessage,
  type IssueCopyTarget
} from '../../../clipboard/issue-copy-target-messages'
import type { JiraIssueWorkspaceAction } from './jira-issue-workspace-content'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

function parseJiraLabels(text: string): Set<string> {
  const labels = text.split(',').map((label) => label.trim())
  return new Set(labels.filter(Boolean))
}

export function useJiraIssueWorkspaceActions({
  displayed,
  titleDraft,
  labelsDraft,
  labelsSource,
  setTitleDraft,
  sendTitle,
  setLabelsDraft,
  setLabelsSource,
  mutateIssue
}: {
  displayed: JiraIssue | null
  titleDraft: string
  labelsDraft: string
  labelsSource: string
  setTitleDraft: (value: string) => void
  sendTitle: (post: () => Promise<boolean>) => Promise<boolean>
  setLabelsDraft: (value: string) => void
  setLabelsSource: (value: string) => void
  mutateIssue: (
    field: string,
    updates: JiraIssueUpdate,
    optimistic?: Partial<JiraIssue>
  ) => Promise<JiraMutationResult>
}) {
  if (labelsSource !== labelsDraft && labelsDraft === displayed?.labels.join(', ')) {
    setLabelsSource(labelsDraft)
  }

  const handleSaveTitle = useCallback(() => {
    if (!displayed) {
      return
    }
    const title = titleDraft.trim()
    if (!title || title === displayed.title) {
      setTitleDraft(displayed.title)
      return
    }
    setTitleDraft(title)
    void sendTitle(async () => (await mutateIssue('title', { title }, { title })).ok)
  }, [displayed, mutateIssue, sendTitle, setTitleDraft, titleDraft])

  const handleSaveLabels = useCallback(() => {
    if (!displayed) {
      return
    }
    const typed = parseJiraLabels(labelsDraft)
    const filled = parseJiraLabels(labelsSource)
    const add = [...typed].filter((label) => !filled.has(label))
    const remove = [...filled].filter((label) => !typed.has(label))
    const removed = new Set(remove)
    const kept = displayed.labels.filter((label) => !removed.has(label))
    const labels = [...new Set([...kept, ...add])]
    setLabelsDraft(labels.join(', '))
    setLabelsSource(displayed.labels.join(', '))
    if (add.length === 0 && remove.length === 0) {
      return
    }
    const updates = { labels, labelOperations: { add, remove } }
    void mutateIssue('labels', updates, { labels })
  }, [displayed, labelsDraft, labelsSource, mutateIssue, setLabelsDraft, setLabelsSource])

  const actionItems = useMemo(
    () => (displayed ? getJiraIssueWorkspaceActions(displayed) : []),
    [displayed]
  )

  return { handleSaveTitle, handleSaveLabels, actionItems }
}

export function buildJiraBranchName(
  issue: Pick<JiraIssue, 'key' | 'title'>,
  options: WorkspaceSeedNameOptions = {}
): string {
  const maxTitleLength = resolveJiraTitleMaxLength(options.jiraIssueTitleMaxLength)
  const title =
    maxTitleLength === undefined ? issue.title : stripLeadingJiraKey(issue.title, issue.key)
  const normalized = removeIntraWordApostrophes(foldLatinAccents(title))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  const slug =
    maxTitleLength === undefined
      ? normalized.slice(0, 52).replace(/-+$/, '')
      : truncateJiraTitleSlug(normalized, maxTitleLength)
  return applyJiraIssueKeyCasing(
    `${issue.key.toLowerCase()}${slug ? `-${slug}` : ''}`,
    issue.key,
    options.jiraIssueKeyCasing
  )
}

export async function copyJiraTextToClipboard(
  text: string,
  target: IssueCopyTarget
): Promise<boolean> {
  try {
    await window.api.ui.writeClipboardText(text)
    toast.success(issueCopiedMessage(target))
    return true
  } catch {
    toast.error(issueCopyFailedMessage(target))
    return false
  }
}

export function getJiraIssueWorkspaceActions(
  issue: JiraIssue,
  t: Translate = translate
): JiraIssueWorkspaceAction[] {
  return [
    {
      label: t('auto.components.JiraIssueWorkspace.69da9a208c', 'Open in Jira'),
      icon: ExternalLink,
      action: () => openAppHttpLink(issue.url)
    },
    {
      label: t('auto.components.JiraIssueWorkspace.779bb91ee0', 'Copy URL'),
      icon: Clipboard,
      action: () => void copyJiraTextToClipboard(issue.url, 'url')
    },
    {
      label: t('auto.components.JiraIssueWorkspace.38839801e8', 'Copy key'),
      icon: Clipboard,
      action: () => void copyJiraTextToClipboard(issue.key, 'key')
    },
    {
      label: t('auto.components.JiraIssueWorkspace.80efa101c5', 'Copy suggested branch name'),
      icon: GitBranch,
      action: () =>
        void copyJiraTextToClipboard(
          buildJiraBranchName(issue, getJiraIssueKeyCasingSeedOptions()),
          'branchName'
        )
    },
    {
      label: t('auto.components.JiraIssueWorkspace.0cc62bd690', 'Copy prompt'),
      icon: Clipboard,
      action: () => void copyJiraTextToClipboard(buildJiraIssuePrompt(issue), 'prompt')
    }
  ]
}
