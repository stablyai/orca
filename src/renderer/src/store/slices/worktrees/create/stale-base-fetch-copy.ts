import { translate } from '@/i18n/i18n'
import type { StaleWorktreeBase } from '#shared/worktree/base-refs/stale-worktree-base'

export type StaleBaseCardCopy = {
  title: string
  impact?: string
  /** Git's own words, only when Orca cannot name the cause. */
  gitOutput?: string
  nextStep?: string
}

export function staleBaseFailedCopy(stale: StaleWorktreeBase): StaleBaseCardCopy {
  const impact = translate(
    'auto.store.slices.worktrees.staleBaseImpact',
    'This workspace may be out of date.'
  )
  const title = translate(
    'auto.store.slices.worktrees.staleBaseTitle',
    "Couldn't fetch {{value0}}",
    { value0: stale.base }
  )
  const checkBoth = translate(
    'auto.store.slices.worktrees.staleBaseCheckNetworkAndCredentials',
    'Check your network and Git credentials.'
  )
  switch (stale.cause) {
    case 'network':
      return {
        title,
        impact,
        nextStep: translate(
          'auto.store.slices.worktrees.staleBaseCheckNetwork',
          'Check your network connection.'
        )
      }
    case 'auth':
      return {
        title,
        impact,
        nextStep: translate(
          'auto.store.slices.worktrees.staleBaseCheckCredentials',
          'Check your Git credentials for {{value0}}.',
          { value0: stale.remote }
        )
      }
    case 'timeout':
      return {
        title: translate(
          'auto.store.slices.worktrees.staleBaseTimedOutTitle',
          'Fetching {{value0}} timed out',
          { value0: stale.base }
        ),
        impact,
        nextStep: checkBoth
      }
    case 'missing_branch':
      return {
        title: translate(
          'auto.store.slices.worktrees.staleBaseMissingTitle',
          '{{value0}} no longer exists',
          { value0: stale.base }
        ),
        impact,
        nextStep: translate(
          'auto.store.slices.worktrees.staleBaseChooseAnother',
          'Choose another base branch next time.'
        )
      }
    // `default`: a newer host may name a cause this app does not know.
    case 'other':
    default:
      return stale.reason
        ? { title, impact, gitOutput: stale.reason }
        : { title, impact, nextStep: checkBoth }
  }
}

export function staleBaseUpdatedCopy(base: string): StaleBaseCardCopy {
  return {
    title: translate(
      'auto.store.slices.worktrees.staleBaseUpdated',
      'Updated to latest {{value0}}',
      { value0: base }
    )
  }
}

export function staleBaseNotMovedCopy(base: string): StaleBaseCardCopy {
  return {
    title: translate('auto.store.slices.worktrees.staleBaseFetched', 'Fetched {{value0}}', {
      value0: base
    }),
    impact: translate(
      'auto.store.slices.worktrees.staleBaseNotMoved',
      "This workspace wasn't changed."
    ),
    nextStep: translate(
      'auto.store.slices.worktrees.staleBaseRebase',
      'To update it, rebase from {{value0}} in Source Control.',
      { value0: base }
    )
  }
}

export function staleBaseRetryLabels(): { idle: string; busy: string } {
  return {
    idle: translate('auto.store.slices.worktrees.staleBaseTryAgain', 'Try again'),
    busy: translate('auto.store.slices.worktrees.staleBaseFetching', 'Fetching…')
  }
}
