import { useEffect } from 'react'
import { toast } from 'sonner'
import { Toaster } from '@/components/ui/sonner'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { LocalBaseRefRefreshResult } from '../../../../../../shared/worktree/base-refs/base-ref-drift-types'
import { showLocalBaseRefRefreshToast } from './local-base-ref-refresh-toast'

const LONG_PATH =
  '/Users/someone/projects/very-long-organization-name/orca-monorepo-checkouts/main-worktree'
const LONG_BRANCH = 'release/2026-11-hotfix-for-workspace-creation-local-base'

const toastStyle = (width: number): React.CSSProperties & Record<`--${string}`, string> => ({
  '--normal-bg': 'var(--notice-surface)',
  '--normal-text': 'var(--popover-foreground)',
  '--normal-border': 'var(--notice-border)',
  '--border-radius': 'var(--radius)',
  '--width': `${width}px`
})

const showToast = (result: LocalBaseRefRefreshResult): void =>
  showLocalBaseRefRefreshToast(
    result,
    { id: 'wt', repoId: 'repo', displayName: 'feature-login', branch: 'feature-login', path: '/w' },
    { updateSettings: async () => {}, runtimeTarget: { kind: 'local' } }
  )

const settle = (ms = 600): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

// Why 340px default: a narrow real toast; 240px is the design's minimum card width.
function ToastFrame({
  result,
  width = 340,
  then
}: {
  result: LocalBaseRefRefreshResult | LocalBaseRefRefreshResult[]
  width?: number
  then?: () => void
}): React.JSX.Element {
  useEffect(() => {
    for (const each of Array.isArray(result) ? result : [result]) {
      showToast(each)
    }
    then?.()
  }, [result, then])
  return (
    <div style={{ height: 380, position: 'relative', transform: 'translateZ(0)' }}>
      <Toaster
        closeButton
        toastOptions={{ className: 'font-sans text-sm' }}
        style={toastStyle(width)}
      />
    </div>
  )
}

// Hover first: sonner pins an expanded (hovered) toast to its measured height.
const openDetails = async (frame: HTMLElement): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 300))
  const doc = frame.ownerDocument
  doc
    .querySelector('[data-sonner-toast]')
    ?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
  doc.querySelector<HTMLButtonElement>('[aria-expanded]')?.click()
  await new Promise((resolve) => setTimeout(resolve, 600))
}

const dirty: LocalBaseRefRefreshResult = {
  status: 'skipped_dirty_worktree',
  baseRef: 'origin/main',
  localBranch: 'main',
  ownerWorktreePath: LONG_PATH
}
const longBranch: LocalBaseRefRefreshResult = {
  status: 'skipped_not_fast_forward',
  baseRef: `origin/${LONG_BRANCH}`,
  localBranch: LONG_BRANCH
}

export const dirtyClosed = defineFixture({
  width: 372,
  render: () => <ToastFrame result={dirty} />
})
export const dirtyOpen = defineFixture({
  width: 372,
  render: () => <ToastFrame result={dirty} />,
  interact: openDetails
})
export const notFastForward = defineFixture({
  width: 372,
  render: () => <ToastFrame result={{ ...dirty, status: 'skipped_not_fast_forward' }} />
})
export const gitError = defineFixture({
  width: 372,
  render: () => <ToastFrame result={{ ...dirty, status: 'skipped_error' }} />
})
export const longBranchClosed = defineFixture({
  width: 372,
  render: () => <ToastFrame result={longBranch} />
})
export const longBranchOpen = defineFixture({
  width: 372,
  render: () => <ToastFrame result={longBranch} />,
  interact: openDetails
})
export const notFastForwardNarrow = defineFixture({
  width: 272,
  render: () => <ToastFrame result={{ ...dirty, status: 'skipped_not_fast_forward' }} width={240} />
})
export const notFastForwardNarrowOpen = defineFixture({
  width: 272,
  render: () => (
    <ToastFrame result={{ ...dirty, status: 'skipped_not_fast_forward' }} width={240} />
  ),
  interact: openDetails
})
export const longBranchNarrow = defineFixture({
  width: 272,
  render: () => <ToastFrame result={longBranch} width={240} />
})

const shallow: LocalBaseRefRefreshResult = {
  status: 'skipped_not_fast_forward',
  baseRef: 'origin/main',
  localBranch: 'main',
  shallowHistory: true
}
const notFastForwardResult: LocalBaseRefRefreshResult = {
  ...dirty,
  status: 'skipped_not_fast_forward'
}
// Why: a later create in the same repo can flip between the shallow and refresh variants.
export const shallowThenRefresh = defineFixture({
  width: 372,
  render: () => <ToastFrame result={[shallow, notFastForwardResult]} />,
  interact: () => settle()
})
export const refreshThenShallow = defineFixture({
  width: 372,
  render: () => <ToastFrame result={[notFastForwardResult, shallow]} />,
  interact: () => settle()
})
const closeThenShow =
  (next: LocalBaseRefRefreshResult) =>
  async (frame: HTMLElement): Promise<void> => {
    await settle(300)
    frame.ownerDocument.querySelector<HTMLButtonElement>('[data-close-button]')?.click()
    await settle()
    showToast(next)
    await settle()
  }
export const refreshClosedThenShallow = defineFixture({
  width: 372,
  render: () => <ToastFrame result={notFastForwardResult} />,
  interact: closeThenShow(shallow)
})
export const shallowClosedThenRefresh = defineFixture({
  width: 372,
  render: () => <ToastFrame result={shallow} />,
  interact: closeThenShow(notFastForwardResult)
})
export const refreshClosedThenRefresh = defineFixture({
  width: 372,
  render: () => <ToastFrame result={notFastForwardResult} />,
  interact: closeThenShow(notFastForwardResult)
})
const showNewerToast = (): void => {
  toast.success('Workspace created')
}
export const stackedBehind = defineFixture({
  width: 372,
  render: () => <ToastFrame result={notFastForwardResult} then={showNewerToast} />
})
export const stackedExpanded = defineFixture({
  width: 372,
  render: () => <ToastFrame result={notFastForwardResult} then={showNewerToast} />,
  interact: async (frame) => {
    await new Promise((resolve) => setTimeout(resolve, 300))
    frame.ownerDocument
      .querySelector('[data-sonner-toaster]')
      ?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    frame.ownerDocument
      .querySelector('[data-sonner-toast]')
      ?.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 600))
  }
})

// Local-only commits on a branch no worktree has checked out: the one-click Sync card.
const LOCAL_OID = '1111111111111111111111111111111111111111'
const REMOTE_OID = '2222222222222222222222222222222222222222'
const localOnly = (localBranch: string, commits: number): LocalBaseRefRefreshResult => ({
  status: 'skipped_not_fast_forward',
  baseRef: `origin/${localBranch}`,
  localBranch,
  localOnly: { commits, localOid: LOCAL_OID, remoteOid: REMOTE_OID }
})
const MID_BRANCH = 'release/2026-q4-hotfixes'

// Stands in for the host's Git: answers Sync with `result` (or never, to hold the Syncing state) and Undo with `undo`.
const answerSync = (result?: unknown, undo?: unknown) => (): void => {
  window.api.runtime.call = ({ method }) => {
    const answer = method === 'git.undoLocalBaseBranchSync' ? undo : result
    return answer === undefined
      ? new Promise(() => {})
      : Promise.resolve({
          id: 'fixture',
          ok: true,
          result: answer,
          _meta: { runtimeId: 'fixture' }
        })
  }
}

const clickButton =
  (label: string, then?: (frame: HTMLElement) => Promise<void>) =>
  async (frame: HTMLElement): Promise<void> => {
    await settle(300)
    const button = Array.from(
      frame.ownerDocument.querySelectorAll<HTMLButtonElement>('[data-toast-card] button')
    ).find((each) => each.textContent === label)
    button?.click()
    await settle()
    await then?.(frame)
  }

const synced = (backupBranch: string) => ({ status: 'synced', backupBranch })
const syncFailed = {
  status: 'failed',
  reason: 'error',
  gitOutput:
    "fatal: cannot lock ref 'refs/heads/main': Unable to create '.git/refs/heads/main.lock': File exists."
}

export const localOnlyRest = defineFixture({
  width: 448,
  render: () => <ToastFrame result={localOnly('main', 2)} width={416} />
})
export const localOnlyRestOne = defineFixture({
  width: 448,
  render: () => <ToastFrame result={localOnly('main', 1)} width={416} />
})
export const localOnlyRestOpen = defineFixture({
  width: 448,
  render: () => <ToastFrame result={localOnly('main', 2)} width={416} />,
  interact: openDetails
})
export const localOnlySyncing = defineFixture({
  width: 448,
  setup: answerSync(),
  render: () => <ToastFrame result={localOnly('main', 2)} width={416} />,
  interact: clickButton('Sync')
})
export const localOnlySynced = defineFixture({
  width: 448,
  setup: answerSync(synced('main-backup')),
  render: () => <ToastFrame result={localOnly('main', 2)} width={416} />,
  interact: clickButton('Sync')
})
export const localOnlySyncedOpen = defineFixture({
  width: 448,
  setup: answerSync(synced('main-backup')),
  render: () => <ToastFrame result={localOnly('main', 2)} width={416} />,
  interact: clickButton('Sync', openDetails)
})
export const localOnlySyncFailed = defineFixture({
  width: 448,
  setup: answerSync(syncFailed),
  render: () => <ToastFrame result={localOnly('main', 2)} width={416} />,
  interact: clickButton('Sync')
})
export const localOnlySyncFailedOpen = defineFixture({
  width: 448,
  setup: answerSync(syncFailed),
  render: () => <ToastFrame result={localOnly('main', 2)} width={416} />,
  interact: clickButton('Sync', openDetails)
})
export const localOnlyLongRest = defineFixture({
  width: 448,
  render: () => <ToastFrame result={localOnly(MID_BRANCH, 2)} width={416} />
})
export const localOnlyLongSynced = defineFixture({
  width: 448,
  setup: answerSync(synced(`${MID_BRANCH}-backup`)),
  render: () => <ToastFrame result={localOnly(MID_BRANCH, 2)} width={416} />,
  interact: clickButton('Sync')
})
export const localOnlyNarrowRest = defineFixture({
  width: 272,
  render: () => <ToastFrame result={localOnly(MID_BRANCH, 2)} width={240} />
})
export const localOnlyNarrowSyncing = defineFixture({
  width: 272,
  setup: answerSync(),
  render: () => <ToastFrame result={localOnly(MID_BRANCH, 2)} width={240} />,
  interact: clickButton('Sync')
})
export const localOnlyNarrowSynced = defineFixture({
  width: 272,
  setup: answerSync(synced(`${MID_BRANCH}-backup-2`)),
  render: () => <ToastFrame result={localOnly(MID_BRANCH, 2)} width={240} />,
  interact: clickButton('Sync')
})
export const localOnlyNarrowSyncFailed = defineFixture({
  width: 272,
  setup: answerSync(syncFailed),
  render: () => <ToastFrame result={localOnly(MID_BRANCH, 2)} width={240} />,
  interact: clickButton('Sync')
})
export const localOnlyVeryLongNarrowSynced = defineFixture({
  width: 272,
  setup: answerSync(synced(`${LONG_BRANCH}-backup`)),
  render: () => <ToastFrame result={localOnly(LONG_BRANCH, 12)} width={240} />,
  interact: clickButton('Sync')
})
export const localOnlyRestored = defineFixture({
  width: 448,
  setup: answerSync(synced('main-backup'), { status: 'restored', backupBranch: 'main-backup' }),
  render: () => <ToastFrame result={localOnly('main', 2)} width={416} />,
  interact: clickButton('Sync', clickButton('Undo'))
})
export const localOnlySyncUncertain = defineFixture({
  width: 448,
  setup: answerSync({ status: 'uncertain', backupBranch: 'main-backup' }),
  render: () => <ToastFrame result={localOnly('main', 2)} width={416} />,
  interact: clickButton('Sync')
})
export const localOnlyNarrowRestored = defineFixture({
  width: 272,
  setup: answerSync(synced(`${MID_BRANCH}-backup`), {
    status: 'restored',
    backupBranch: `${MID_BRANCH}-backup`
  }),
  render: () => <ToastFrame result={localOnly(MID_BRANCH, 2)} width={240} />,
  interact: clickButton('Sync', clickButton('Undo'))
})
export const localOnlyNarrowSyncedCheckedOutAfter = defineFixture({
  width: 272,
  setup: answerSync({ ...synced(`${LONG_BRANCH}-backup`), checkedOutAfter: true }),
  render: () => <ToastFrame result={localOnly(LONG_BRANCH, 2)} width={240} />,
  interact: clickButton('Sync')
})
export const localOnlyNarrowRestoredCheckedOutAfter = defineFixture({
  width: 272,
  setup: answerSync(synced(`${LONG_BRANCH}-backup`), {
    status: 'restored',
    backupBranch: `${LONG_BRANCH}-backup`,
    checkedOutAfter: true
  }),
  render: () => <ToastFrame result={localOnly(LONG_BRANCH, 2)} width={240} />,
  interact: clickButton('Sync', clickButton('Undo'))
})
