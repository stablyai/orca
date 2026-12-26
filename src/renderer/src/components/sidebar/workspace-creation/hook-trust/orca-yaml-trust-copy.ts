import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { OrcaHookTrustKind } from '../../../../../../shared/workspace-setup/hooks/orca-hook-trust-entries'

type ScriptKind = Exclude<OrcaHookTrustKind, 'reviewCommand'>

export type TrustDialogCopy = {
  title: string
  description: string
  heading: string
}

/** Copy for a created workspace whose branch has different setup commands than the ones approved. */
export function getCreatedBranchCopy(t: Translate = translate): TrustDialogCopy {
  return {
    title: t(
      'worktree.setupTrust.branchDiffersTitle',
      "This workspace's branch has different setup commands"
    ),
    description: t(
      'worktree.setupTrust.branchDiffersBody',
      "The workspace was created, but its setup didn't run: its branch's <code>orca.yaml</code> differs from what you approved. Run these for this workspace only if you trust <repo/>."
    ),
    heading: t('worktree.setupTrust.branchSetupScript', "Branch's setup script")
  }
}

/** Copy for an automation whose run skipped setup because its branch's commands changed. */
export function getAutomationReviewCopy(t: Translate = translate): TrustDialogCopy {
  return {
    title: t(
      'automations.setupTrust.reviewTitle',
      'Approve the new setup commands for this automation?'
    ),
    description: t(
      'automations.setupTrust.reviewBody',
      "A run skipped setup because its branch's <code>orca.yaml</code> setup commands changed. Approving lets later runs use these commands. Only approve if you trust <repo/>."
    ),
    heading: t('worktree.setupTrust.branchSetupScript', "Branch's setup script")
  }
}

/** Copy for approving a repo's archive script after a delete skipped it. */
export function getDeletedArchiveApproveCopy(
  repoName: string,
  t: Translate = translate
): TrustDialogCopy {
  return {
    title: t('worktree.archiveTrust.deletedApproveTitle', 'Approve archive script from {{repo}}?', {
      repo: repoName
    }),
    description: t(
      'worktree.archiveTrust.deletedApproveBody',
      'The workspace was deleted without running it. Approve to run it when future workspaces are removed. Only approve if you trust <repo/>.'
    ),
    heading: getScriptHeading('archive', false, t)
  }
}

export function getTitle(
  kind: ScriptKind,
  repoName: string,
  previouslyApproved: boolean,
  t: Translate = translate
): string {
  const repo = { repo: repoName }
  if (previouslyApproved) {
    switch (kind) {
      case 'setup':
        return t(
          'auto.components.sidebar.OrcaYamlTrustDialog.setupChangedTitle',
          "{{repo}}'s setup script changed — run the new version?",
          repo
        )
      case 'initialize':
        return t(
          'auto.components.sidebar.OrcaYamlTrustDialog.initializeChangedTitle',
          "{{repo}}'s initialize script changed — run the new version?",
          repo
        )
      case 'refresh':
        return t(
          'auto.components.sidebar.OrcaYamlTrustDialog.refreshChangedTitle',
          "{{repo}}'s refresh script changed — run the new version?",
          repo
        )
      case 'commands':
        return t(
          'auto.components.sidebar.OrcaYamlTrustDialog.commandsChangedTitle',
          "{{repo}}'s project commands changed — run the new version?",
          repo
        )
      case 'archive':
        return t(
          'auto.components.sidebar.OrcaYamlTrustDialog.archiveChangedTitle',
          "{{repo}}'s archive script changed — run the new version?",
          repo
        )
      case 'issueCommand':
        return t(
          'auto.components.sidebar.OrcaYamlTrustDialog.issueCommandChangedTitle',
          "{{repo}}'s issue command changed — run the new version?",
          repo
        )
      case 'vmRecipe':
        return t(
          'auto.components.sidebar.OrcaYamlTrustDialog.vmRecipeChangedTitle',
          "{{repo}}'s VM recipe changed — run the new version?",
          repo
        )
    }
  }
  switch (kind) {
    case 'setup':
      return t(
        'auto.components.sidebar.OrcaYamlTrustDialog.setupRunTitle',
        'Run setup script from {{repo}}?',
        repo
      )
    case 'initialize':
      return t(
        'auto.components.sidebar.OrcaYamlTrustDialog.initializeRunTitle',
        'Run initialize script from {{repo}}?',
        repo
      )
    case 'refresh':
      return t(
        'auto.components.sidebar.OrcaYamlTrustDialog.refreshRunTitle',
        'Run refresh script from {{repo}}?',
        repo
      )
    case 'commands':
      return t(
        'auto.components.sidebar.OrcaYamlTrustDialog.commandsRunTitle',
        'Run project command from {{repo}}?',
        repo
      )
    case 'archive':
      return t(
        'auto.components.sidebar.OrcaYamlTrustDialog.archiveRunTitle',
        'Run archive script from {{repo}}?',
        repo
      )
    case 'issueCommand':
      return t(
        'auto.components.sidebar.OrcaYamlTrustDialog.issueCommandRunTitle',
        'Run issue command from {{repo}}?',
        repo
      )
    case 'vmRecipe':
      return t(
        'auto.components.sidebar.OrcaYamlTrustDialog.vmRecipeRunTitle',
        'Run VM recipe from {{repo}}?',
        repo
      )
  }
}

// Templates embed <code>orca.yaml</code>, <repo/>, <host/> and <folder/> slots filled by the component.
export function getDescription(
  kind: ScriptKind,
  previouslyApproved: boolean,
  t: Translate = translate,
  sharedFolder = false,
  onHost = false
): string {
  if (kind === 'archive' && sharedFolder) {
    return previouslyApproved
      ? t(
          'auto.components.sidebar.OrcaYamlTrustDialog.archiveSharedFolderChangedBody',
          '<code>orca.yaml</code> changed since you last approved. Every workspace in this project shares the folder <folder/>, and the archive script runs there when this workspace is removed.'
        )
      : t(
          'auto.components.sidebar.OrcaYamlTrustDialog.archiveSharedFolderRunBody',
          "Every workspace in this project shares the folder <folder/>. This project's <code>orca.yaml</code> archive script runs there when this workspace is removed. Only run if you trust <repo/>."
        )
  }
  if (previouslyApproved) {
    switch (kind) {
      case 'setup':
        return t(
          'auto.components.sidebar.OrcaYamlTrustDialog.setupChangedBody',
          '<code>orca.yaml</code> changed since you last approved. Re-review before it runs when this workspace is created.'
        )
      case 'initialize':
        return t(
          'auto.components.sidebar.OrcaYamlTrustDialog.initializeChangedBody',
          '<code>orca.yaml</code> changed since you last approved. Re-review before it initializes a fresh checkout.'
        )
      case 'refresh':
        return t(
          'auto.components.sidebar.OrcaYamlTrustDialog.refreshChangedBody',
          '<code>orca.yaml</code> changed since you last approved. Re-review before it refreshes this checkout.'
        )
      case 'commands':
        return t(
          'auto.components.sidebar.OrcaYamlTrustDialog.commandsChangedBody',
          '<code>orca.yaml</code> changed since you last approved. Re-review before running project commands.'
        )
      case 'archive':
        return t(
          'auto.components.sidebar.OrcaYamlTrustDialog.archiveChangedBody',
          '<code>orca.yaml</code> changed since you last approved. Re-review before it runs when this workspace is removed.'
        )
      case 'issueCommand':
        return t(
          'auto.components.sidebar.OrcaYamlTrustDialog.issueCommandChangedBody',
          '<code>orca.yaml</code> changed since you last approved. Re-review before it runs when this workspace launches with a linked issue.'
        )
      case 'vmRecipe':
        return t(
          'auto.components.sidebar.OrcaYamlTrustDialog.vmRecipeChangedBody',
          '<code>orca.yaml</code> changed since you last approved. Re-review before it runs before provisioning a VM.'
        )
    }
  }
  switch (kind) {
    case 'setup':
      if (onHost) {
        return t(
          'auto.components.sidebar.OrcaYamlTrustDialog.setupRunOnHostBody',
          "This repository's <code>orca.yaml</code> runs on <host/> when this workspace is created. Only run if you trust <repo/>."
        )
      }
      return t(
        'auto.components.sidebar.OrcaYamlTrustDialog.setupRunBody',
        "This repository's <code>orca.yaml</code> runs on your machine when this workspace is created. Only run if you trust <repo/>."
      )
    case 'initialize':
      return t(
        'auto.components.sidebar.OrcaYamlTrustDialog.initializeRunBody',
        "This repository's <code>orca.yaml</code> initializes fresh checkouts on your machine. Only run if you trust <repo/>."
      )
    case 'refresh':
      return t(
        'auto.components.sidebar.OrcaYamlTrustDialog.refreshRunBody',
        "This repository's <code>orca.yaml</code> refreshes updated checkouts on your machine. Only run if you trust <repo/>."
      )
    case 'commands':
      return t(
        'auto.components.sidebar.OrcaYamlTrustDialog.commandsRunBody',
        "This repository's <code>orca.yaml</code> defines commands that run on your machine. Only run if you trust <repo/>."
      )
    case 'archive':
      if (onHost) {
        return t(
          'auto.components.sidebar.OrcaYamlTrustDialog.archiveRunOnHostBody',
          "This repository's <code>orca.yaml</code> runs on <host/> when this workspace is removed. Only run if you trust <repo/>."
        )
      }
      return t(
        'auto.components.sidebar.OrcaYamlTrustDialog.archiveRunBody',
        "This repository's <code>orca.yaml</code> runs on your machine when this workspace is removed. Only run if you trust <repo/>."
      )
    case 'issueCommand':
      if (onHost) {
        return t(
          'auto.components.sidebar.OrcaYamlTrustDialog.issueCommandRunOnHostBody',
          "This repository's <code>orca.yaml</code> runs on <host/> when this workspace launches with a linked issue. Only run if you trust <repo/>."
        )
      }
      return t(
        'auto.components.sidebar.OrcaYamlTrustDialog.issueCommandRunBody',
        "This repository's <code>orca.yaml</code> runs on your machine when this workspace launches with a linked issue. Only run if you trust <repo/>."
      )
    case 'vmRecipe':
      return t(
        'auto.components.sidebar.OrcaYamlTrustDialog.vmRecipeRunBody',
        "This repository's <code>orca.yaml</code> runs on your machine before provisioning a VM. Only run if you trust <repo/>."
      )
  }
}

export function getScriptHeading(
  kind: ScriptKind,
  previouslyApproved: boolean,
  t: Translate = translate
): string {
  switch (kind) {
    case 'setup':
      return previouslyApproved
        ? t('auto.components.sidebar.OrcaYamlTrustDialog.newSetupScript', 'New setup script')
        : t('auto.components.sidebar.OrcaYamlTrustDialog.setupScript', 'Setup script')
    case 'initialize':
      return previouslyApproved
        ? t(
            'auto.components.sidebar.OrcaYamlTrustDialog.newInitializeScript',
            'New initialize script'
          )
        : t('auto.components.sidebar.OrcaYamlTrustDialog.initializeScript', 'Initialize script')
    case 'refresh':
      return previouslyApproved
        ? t('auto.components.sidebar.OrcaYamlTrustDialog.newRefreshScript', 'New refresh script')
        : t('auto.components.sidebar.OrcaYamlTrustDialog.refreshScript', 'Refresh script')
    case 'commands':
      return previouslyApproved
        ? t('auto.components.sidebar.OrcaYamlTrustDialog.newCommands', 'New project commands')
        : t('auto.components.sidebar.OrcaYamlTrustDialog.commands', 'Project commands')
    case 'archive':
      return previouslyApproved
        ? t('auto.components.sidebar.OrcaYamlTrustDialog.newArchiveScript', 'New archive script')
        : t('auto.components.sidebar.OrcaYamlTrustDialog.archiveScript', 'Archive script')
    case 'issueCommand':
      return previouslyApproved
        ? t('auto.components.sidebar.OrcaYamlTrustDialog.newIssueCommand', 'New issue command')
        : t('auto.components.sidebar.OrcaYamlTrustDialog.issueCommand', 'Issue command')
    case 'vmRecipe':
      return previouslyApproved
        ? t('auto.components.sidebar.OrcaYamlTrustDialog.newVmRecipe', 'New VM recipe')
        : t('auto.components.sidebar.OrcaYamlTrustDialog.vmRecipe', 'VM recipe')
  }
}
