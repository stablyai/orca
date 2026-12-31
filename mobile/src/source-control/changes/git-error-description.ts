import {
  describeLoadError,
  type LoadErrorDescription
} from '../../components/feedback/load-error-description'
import type { Translate } from '../../i18n/mobile-i18n'

// Git's own output, whose useful part is often its last lines ("hint: …").
const GIT_OUTPUT = /^(fatal:|error:|hint:|remote:|To |! \[)/m

// The computer's link to the remote, not the phone's to the computer.
const REMOTE_UNREACHABLE =
  /^(ssh: |kex_exchange_identification: |Network error\.)|Could not resolve host|Failed to connect to|closed by remote host/m

/** What to do about a refusal Git often gives, from its own words or the computer's reading of them. */
export function gitErrorNextStep(error: string, t: Translate): string | null {
  if (/\.lock': File exists/.test(error)) {
    return t('sourceControl.gitErrors.busy', 'Git is busy on your computer. Try again in a moment.')
  }
  if (/would be overwritten by|would overwrite (local|untracked)/.test(error)) {
    return t(
      'sourceControl.gitErrors.changesInTheWay',
      'Some of your changes are in the way. Commit or discard them first.'
    )
  }
  // A fetch can be a refused non-fast-forward too, and a pull does not help there.
  if (/non-fast-forward|fetch first/.test(error) && /^Push rejected|failed to push/m.test(error)) {
    return t('sourceControl.gitErrors.pullFirst', 'The remote has newer commits. Pull first.')
  }
  if (REMOTE_UNREACHABLE.test(error)) {
    return t(
      'sourceControl.gitErrors.remoteUnreachable',
      'Your computer couldn’t reach the Git remote. Try again.'
    )
  }
  return null
}

/**
 * One plain sentence for a failed read or action, with Git's words as its details. `lead` is the
 * part of `error` that already says what failed, e.g. which file; `failed` stands in where Git's
 * words are all there is.
 */
export function describeGitError(
  error: string,
  t: Translate,
  lead: string | null,
  failed = t('sourceControl.runners.actionFailed', 'Source control action failed')
): LoadErrorDescription {
  const said = lead === null ? error : error.slice(lead.length).trim()
  if (lead !== null && said === '') {
    return { message: lead, details: null }
  }
  const step = gitErrorNextStep(said, t)
  if (step === null && GIT_OUTPUT.test(said)) {
    return { message: lead ?? failed, details: said }
  }
  const { message, details } =
    step === null ? describeLoadError(said, t, Infinity) : { message: step, details: said }
  return { message: lead === null ? message : `${lead} ${message}`, details }
}
