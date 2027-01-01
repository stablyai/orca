import type { Translate } from '../../i18n/mobile-i18n'
import type { MobileGitStatusHostPayload } from '../git/git-status-reply-schema'

/** Starts the busy action of a switch; the branch's name follows. */
export const CHECKOUT_ACTION = 'checkout:'

const REMOTE_WORK: Record<string, 'fetch' | 'pull' | 'push' | 'sync' | 'rebase'> = {
  fetch: 'fetch',
  pull: 'pull',
  'fast-forward': 'pull',
  push: 'push',
  'force-push': 'push',
  publish: 'push',
  'commit-push': 'push',
  sync: 'sync',
  'commit-sync': 'sync',
  rebase: 'rebase'
}

export function isBranchWork(actionId: string): boolean {
  return actionId.startsWith(CHECKOUT_ACTION) || actionId in REMOTE_WORK
}

/** Whether the branch as it stands shows that a Push, Pull or Sync went through. */
export function branchShowsDone(
  actionId: string,
  status: MobileGitStatusHostPayload | null
): boolean {
  const work = REMOTE_WORK[actionId]
  const { hasUpstream = false, ahead, behind } = status?.upstreamStatus ?? {}
  return (
    hasUpstream &&
    ((work === 'push' && ahead === 0) ||
      (work === 'pull' && behind === 0) ||
      (work === 'sync' && ahead === 0 && behind === 0))
  )
}

/** What Git is doing to the branch now, for the branch line: a switch takes the branch's place, the rest its sync state's. */
export function branchWorkText(
  busyAction: string | null,
  t: Translate
): { place: 'branch' | 'sync'; text: string } | null {
  if (busyAction?.startsWith(CHECKOUT_ACTION)) {
    const branch = busyAction.slice(CHECKOUT_ACTION.length)
    return {
      place: 'branch',
      text: t('sourceControl.changesHeader.switchingTo', 'Switching to {{branch}}', { branch })
    }
  }
  switch (busyAction === null ? undefined : REMOTE_WORK[busyAction]) {
    case 'fetch':
      return { place: 'sync', text: t('sourceControl.changesHeader.fetching', 'Fetching…') }
    case 'pull':
      return { place: 'sync', text: t('sourceControl.changesHeader.pulling', 'Pulling…') }
    case 'push':
      return { place: 'sync', text: t('sourceControl.changesHeader.pushing', 'Pushing…') }
    case 'sync':
      return { place: 'sync', text: t('sourceControl.changesHeader.syncing', 'Syncing…') }
    case 'rebase':
      return { place: 'sync', text: t('sourceControl.changesHeader.rebasing', 'Rebasing') }
    case undefined:
      return null
  }
}
