import {
  describeLoadError,
  type LoadErrorDescription
} from '../../components/feedback/load-error-description'
import type { Translate } from '../../i18n/mobile-i18n'

// Git's own output, whose useful part is often its last lines ("hint: …").
const GIT_OUTPUT = /^(fatal:|error:|hint:|remote:|To |! \[)/m

/** What to do about a refusal Git often gives, from its own words or the computer's reading of them. */
function nextStep(error: string, t: Translate): string | null {
  if (/\.lock': File exists/.test(error)) {
    return t('sourceControl.gitErrors.busy', 'Git is busy on your computer. Try again in a moment.')
  }
  if (/would be overwritten by|would overwrite (local|untracked)/.test(error)) {
    return t(
      'sourceControl.gitErrors.changesInTheWay',
      'Some of your changes are in the way. Commit or discard them first.'
    )
  }
  if (/non-fast-forward|fetch first/.test(error)) {
    return t('sourceControl.gitErrors.pullFirst', 'The remote has newer commits. Pull first.')
  }
  return null
}

/**
 * One plain sentence for a failed read or action, with Git's words as its details. `lead` is the
 * part of `error` that already says what failed, e.g. which file.
 */
export function describeGitError(
  error: string,
  t: Translate,
  lead: string | null
): LoadErrorDescription {
  const said = lead === null ? error : error.slice(lead.length).trim()
  if (lead !== null && said === '') {
    return { message: lead, details: null }
  }
  const step = nextStep(said, t)
  if (step === null && GIT_OUTPUT.test(said)) {
    const failed = t('sourceControl.runners.actionFailed', 'Source control action failed')
    return { message: lead ?? failed, details: said }
  }
  const { message, details } =
    step === null ? describeLoadError(said, t, Infinity) : { message: step, details: said }
  return { message: lead === null ? message : `${lead} ${message}`, details }
}
