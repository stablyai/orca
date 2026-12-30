import { isGitAccessFailure } from '../../../../src/shared/git/remotes/git-access-failure'
import {
  describeLoadError,
  type LoadErrorDescription
} from '../../components/feedback/load-error-description'
import type { Translate } from '../../i18n/mobile-i18n'

// Errors that show as the update notice, which names the computer. Here, not beside what starts
// a workspace: the workspace list says them too, without loading the launcher.
export const PROMPT_NEEDS_NEWER_HOST = 'prompt_needs_newer_host'
export const THREAD_NEEDS_NEWER_HOST = 'thread_needs_newer_host'
export const NO_PROJECT_NEEDS_NEWER_HOST = 'no_project_needs_newer_host'
export const BRANCH_CHOICE_NEEDS_NEWER_HOST = 'branch_choice_needs_newer_host'

/** What the computer's Orca is too old for, when that is why nothing started. */
export function newerHostFeature(error: string, t: Translate): string | null {
  switch (error) {
    case PROMPT_NEEDS_NEWER_HOST:
      return t(
        'newWorkspace.launcher.promptNeedsNewerOrca',
        'Starting with a task needs a newer version.'
      )
    case THREAD_NEEDS_NEWER_HOST:
      return t(
        'newWorkspace.launcher.threadNeedsNewerOrca',
        'Starting an agent in an existing workspace needs a newer version.'
      )
    case NO_PROJECT_NEEDS_NEWER_HOST:
      return t(
        'newWorkspace.launcher.noProjectNeedsNewerOrca',
        'Starting without a project needs a newer version.'
      )
    case BRANCH_CHOICE_NEEDS_NEWER_HOST:
      return t(
        'components.newWorktreeFormSheet.branchChoiceNeedsNewerOrca',
        'Choosing a branch needs a newer version.'
      )
    default:
      return null
  }
}

const NO_BASE =
  /is not a commit|invalid reference: |not a valid object name|couldn't find remote ref/i
const DISK_FULL = /\bENOSPC\b|No space left on device/i
const GIT_MARK = /\b(?:fatal|error): |^Command failed/

/** Why nothing started, in one plain sentence, with the computer's own words as its details. */
export function describeCreateError(error: string, t: Translate): LoadErrorDescription {
  const mark = GIT_MARK.exec(error)
  // Orca's own refusals are whole sentences, whatever paths they name.
  if (!mark && /[.!?。！？]$/.test(error)) {
    return { message: error, details: null }
  }
  if (NO_BASE.test(error)) {
    return {
      message: t(
        'newWorkspace.errors.noBase',
        'Couldn’t find the branch to start from. Pick another one and try again.'
      ),
      details: error
    }
  }
  if (DISK_FULL.test(error)) {
    return {
      message: t('common.loadError.diskFull', 'Your computer’s disk is full.'),
      details: error
    }
  }
  if (isGitAccessFailure(error)) {
    return {
      message: t(
        'newWorkspace.errors.noGitAccess',
        'Your computer couldn’t sign in to this project’s Git server.'
      ),
      details: error
    }
  }
  // From Git's mark on: a notice joins its lines, which hides the mark behind Git's progress.
  const { message, details } = describeLoadError(error.slice(mark?.index), t, Infinity)
  return { message, details: details && error }
}
