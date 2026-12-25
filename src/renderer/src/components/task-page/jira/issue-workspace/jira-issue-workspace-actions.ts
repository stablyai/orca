import { useCallback, useMemo, useState } from 'react'
import { Clipboard, ExternalLink, GitBranch } from 'lucide-react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type {
  JiraIssue,
  JiraIssueUpdate,
  JiraMutationResult
} from '../../../../../../shared/jira/jira-types'
import { applyJiraIssueKeyCasing } from '../../../../../../shared/workspace/naming/workspace-name'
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

function parseJiraLabels(text: string): string[] {
  const labels = text.split(',').map((label) => label.trim())
  return [...new Set(labels)].filter(Boolean)
}

export function useJiraIssueWorkspaceActions({
  displayed,
  titleDraft,
  labelsDraft,
  setTitleDraft,
  setLabelsDraft,
  mutateIssue
}: {
  displayed: JiraIssue | null
  titleDraft: string
  labelsDraft: string
  setTitleDraft: (value: string) => void
  setLabelsDraft: (value: string) => void
  mutateIssue: (
    field: string,
    updates: JiraIssueUpdate,
    optimistic?: Partial<JiraIssue>
  ) => Promise<JiraMutationResult>
}) {
  // The labels as last filled in, so a label a teammate adds later never counts as removed here.
  const [labelsSource, setLabelsSource] = useState('')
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
    void mutateIssue('title', { title }, { title })
  }, [displayed, mutateIssue, setTitleDraft, titleDraft])

  const handleSaveLabels = useCallback(async () => {
    if (!displayed) {
      return
    }
    const typed = parseJiraLabels(labelsDraft)
    const filled = parseJiraLabels(labelsSource)
    const add = typed.filter((label) => !filled.includes(label))
    const remove = filled.filter((label) => !typed.includes(label))
    const kept = displayed.labels.filter((label) => !remove.includes(label))
    const labels = [...new Set([...kept, ...add])]
    const unsavedText = displayed.labels.join(', ')
    const savedText = labels.join(', ')
    setLabelsDraft(savedText)
    setLabelsSource(savedText)
    if (add.length === 0 && remove.length === 0) {
      return
    }
    const updates = { labels, labelOperations: { add, remove } }
    const { ok } = await mutateIssue('labels', updates, { labels })
    if (!ok) {
      setLabelsSource((source) => (source === savedText ? unsavedText : source))
    }
  }, [displayed, labelsDraft, labelsSource, mutateIssue, setLabelsDraft])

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
  const slug = foldLatinAccents(issue.title)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 52)
    .replace(/-+$/, '')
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
