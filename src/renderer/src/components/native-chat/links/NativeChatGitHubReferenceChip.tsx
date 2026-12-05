import { CircleDot, GitPullRequest } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { parseGitHubIssueOrPRLink } from '../../../../../shared/github/repositories/links'
import { NativeChatPromptPill } from '../composer/editor/NativeChatPromptPill'

export function NativeChatGitHubReferenceChip({
  url,
  selected = false
}: {
  url: string
  selected?: boolean
}) {
  const t = useTranslate()
  const link = parseGitHubIssueOrPRLink(url)
  if (!link) {
    return <>{url}</>
  }
  const isPullRequest = link.type === 'pr'
  const kind = isPullRequest
    ? t('worktreeJumpPalette.matchLabel.pr', 'PR')
    : t('worktreeJumpPalette.matchLabel.issue', 'Issue')
  return (
    <NativeChatPromptPill
      icon={isPullRequest ? GitPullRequest : CircleDot}
      label={`${kind} #${link.number}`}
      selected={selected}
      title={url}
    />
  )
}
