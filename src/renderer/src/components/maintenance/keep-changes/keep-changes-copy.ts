import type { Translate } from '@/i18n/use-translate'
import type { KeepChangesProblem, KeepChangesStep } from '#shared/updater/keep-changes-update'

export const KEEP_CHANGES_STEPS: readonly KeepChangesStep[] = [
  'checking',
  'fetching',
  'applying',
  'installing',
  'building'
]

export function keepChangesStepLabel(step: KeepChangesStep, t: Translate): string {
  switch (step) {
    case 'checking':
      return t('updates.keepChanges.step.checking', 'Check your source code')
    case 'fetching':
      return t('updates.keepChanges.step.fetching', 'Download the official version')
    case 'applying':
      return t('updates.keepChanges.step.applying', 'Move your changes')
    case 'installing':
      return t('updates.keepChanges.step.installing', 'Install dependencies')
    case 'building':
      return t('updates.keepChanges.step.building', 'Build the app')
  }
}

export function keepChangesProblemText(
  problem: KeepChangesProblem,
  details: readonly string[],
  t: Translate
): string {
  switch (problem) {
    case 'source-missing':
      return t(
        'updates.keepChanges.problem.sourceMissing',
        'Orca can’t verify the original commits. Choose a folder with the original branch, or rebuild Orca from your current branch if you rewrote its history.'
      )
    case 'uncommitted-changes':
      return t(
        'updates.keepChanges.problem.uncommitted',
        'Some of your changes are not committed. Commit them so they move too, then try again.'
      )
    case 'merge-commits':
      return t(
        'updates.keepChanges.problem.mergeCommits',
        'Your changes include merge commits, which Orca can’t move one by one. Rebase them into plain commits. If this build already included those merges, rebuild Orca from the rebased branch. Otherwise, try again.'
      )
    case 'no-changes':
      return t(
        'updates.keepChanges.problem.noChanges',
        'This app has no commits of its own, so there is nothing to keep. Download the official version instead.'
      )
    case 'newer-than-release':
      return t(
        'updates.keepChanges.problem.newerThanRelease',
        'You built this Orca from newer source than this version. Updating would take away {{changes}} official changes you already have. Wait for a later version.',
        { changes: details[0] ?? '' }
      )
    case 'outdated':
      return details.length > 0
        ? t(
            'updates.keepChanges.problem.outdated',
            'You changed your source code after this version was built. These changes are not in it:'
          )
        : t(
            'updates.keepChanges.problem.outdatedRewritten',
            'You changed your source code after this version was built, so the two no longer match.'
          )
    case 'missing-tools':
      return t(
        'updates.keepChanges.problem.missingTools',
        'Building Orca needs tools that are missing on this Mac. Install them, then try again.'
      )
    case 'disk-space':
      return t(
        'updates.keepChanges.problem.diskSpace',
        'Building Orca needs 8 GB of free space. Free some up, then try again.'
      )
    case 'fetch-failed':
      return t(
        'updates.keepChanges.problem.fetchFailed',
        'Orca couldn’t download the official version. Check your connection, then try again.'
      )
    case 'apply-failed':
      return t('updates.keepChanges.problem.applyFailed', 'Orca couldn’t move your changes.')
    case 'build-failed':
      return t(
        'updates.keepChanges.problem.buildFailed',
        'Your changes moved over, but the new version did not build.'
      )
    case 'incompatible':
      return t(
        'updates.keepChanges.problem.incompatible',
        'That version can’t open the data this Orca saved, so Orca did not switch.'
      )
    case 'open-terminals':
      return t(
        'updates.keepChanges.problem.openTerminals',
        'That version can’t take over the terminals that are open now. Switching closes them and stops what runs in them.'
      )
    case 'other-instances':
      return t(
        'updates.keepChanges.problem.otherInstances',
        'Another Orca window or server is using this app. Close it, then try again.'
      )
    case 'switch-failed':
      return t(
        'updates.keepChanges.problem.switchFailed',
        'Orca couldn’t replace the app. If macOS asked to let Orca manage other apps, allow it, then try again.'
      )
    case 'new-version-failed':
      return t(
        'updates.keepChanges.problem.newVersionFailed',
        'The other version did not open, so Orca put this one back.'
      )
    case 'interrupted':
      return t(
        'updates.keepChanges.problem.interrupted',
        'Orca closed before the update was done. It can go on from where it stopped.'
      )
  }
}
