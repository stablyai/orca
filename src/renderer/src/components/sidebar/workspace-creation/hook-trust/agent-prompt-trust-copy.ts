import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { OrcaPromptTrustKind } from '../../../../../../shared/workspace-setup/hooks/orca-hook-trust-entries'
import type { TrustDialogCopy } from './orca-yaml-trust-copy'

/** Copy for repository text that becomes the agent's prompt instead of a command Orca runs. */
export function getPromptCopy(
  kind: OrcaPromptTrustKind,
  repoName: string,
  previouslyApproved: boolean,
  t: Translate = translate
): TrustDialogCopy {
  const repo = { repo: repoName }
  if (kind === 'reviewCommand') {
    return {
      title: previouslyApproved
        ? t(
            'auto.components.sidebar.OrcaYamlTrustDialog.reviewPromptChangedTitle',
            "{{repo}}'s review prompt changed — use the new version?",
            repo
          )
        : t(
            'auto.components.sidebar.OrcaYamlTrustDialog.reviewPromptUseTitle',
            'Use review prompt from {{repo}}?',
            repo
          ),
      description: t(
        'auto.components.sidebar.OrcaYamlTrustDialog.reviewPromptUseBody',
        'Orca sends this text from the repository to the agent as its prompt when this workspace launches with a linked pull or merge request. Only use it if you trust <repo/>.'
      ),
      heading: t('auto.components.sidebar.OrcaYamlTrustDialog.reviewPrompt', 'Review prompt')
    }
  }
  return {
    title: previouslyApproved
      ? t(
          'auto.components.sidebar.OrcaYamlTrustDialog.issuePromptChangedTitle',
          "{{repo}}'s issue prompt changed — use the new version?",
          repo
        )
      : t(
          'auto.components.sidebar.OrcaYamlTrustDialog.issuePromptUseTitle',
          'Use issue prompt from {{repo}}?',
          repo
        ),
    description: t(
      'auto.components.sidebar.OrcaYamlTrustDialog.issuePromptUseBody',
      'Orca sends this text from the repository to the agent as its prompt when this workspace launches with a linked issue. Only use it if you trust <repo/>.'
    ),
    heading: t('auto.components.sidebar.OrcaYamlTrustDialog.issuePrompt', 'Issue prompt')
  }
}
