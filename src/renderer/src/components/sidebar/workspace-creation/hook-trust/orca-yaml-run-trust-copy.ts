import type { Translate } from '@/i18n/use-translate'

// @protected-copy scope=file
// Copy for orca.yaml run actions (the Run button), kept beside the shared trust copy.

export function getRunActionsTitle(t: Translate, repo: { repo: string }, changed: boolean): string {
  return changed
    ? t(
        'auto.components.sidebar.OrcaYamlTrustDialog.runChangedTitle',
        "{{repo}}'s run actions changed — run the new version?",
        repo
      )
    : t(
        'auto.components.sidebar.OrcaYamlTrustDialog.runRunTitle',
        'Run actions from {{repo}}?',
        repo
      )
}

export function getRunActionsDescription(t: Translate, changed: boolean): string {
  return changed
    ? t(
        'auto.components.sidebar.OrcaYamlTrustDialog.runChangedBody',
        '<code>orca.yaml</code> changed since you last approved. Re-review before these run from the Run button.'
      )
    : t(
        'auto.components.sidebar.OrcaYamlTrustDialog.runRunBody',
        "This repository's <code>orca.yaml</code> defines these run actions. They run in this workspace's terminal when you start them. Only run if you trust <repo/>."
      )
}

export function getRunActionsHeading(t: Translate, previouslyApproved: boolean): string {
  return previouslyApproved
    ? t('auto.components.sidebar.OrcaYamlTrustDialog.newRunActions', 'New run actions')
    : t('auto.components.sidebar.OrcaYamlTrustDialog.runActions', 'Run actions')
}
