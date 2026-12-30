import { toast } from 'sonner'
import { getKeepLocalMainUpToDateTitle } from '@/store/slices/worktrees/create/keep-local-main-up-to-date-setting'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import {
  LocalBaseRefCardDetailText,
  LocalBaseRefNotUpdatedCard,
  TextAroundName,
  TruncatedLine
} from './local-base-ref-not-updated-card'
import {
  isLocalOnlyCardPinned,
  shortRemoteBranch,
  showLocalOnlyCommitsToast
} from './local-base-ref-local-only-toast'
import { notUpdatedTitle, stopCheckingLabel } from './local-base-ref-local-only-copy'
import {
  dismissLocalBaseRefToast,
  hasOpenLocalBaseRefToast,
  isLocalBaseRefToastShowing,
  openLocalBaseRefToastId,
  renderLocalBaseRefToast,
  rerenderLocalBaseRefToast,
  retireLocalBaseRefToast
} from './local-base-ref-toast-lifecycle'
import type { AppState } from '@/store/types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { LocalBaseRefRefreshResult } from '../../../../../../shared/worktree/base-refs/base-ref-drift-types'
import type { Worktree } from '../../../../../../shared/worktree/types'

export function localBaseRefRefreshFailureDetail(result: LocalBaseRefRefreshResult): string {
  const ownerWorktreePath = result.ownerWorktreePath?.trim()
  switch (result.status) {
    case 'skipped_dirty_worktree':
      // Create already succeeded — guide cleanup + manual base update, not "try again".
      return ownerWorktreePath
        ? translate(
            'auto.store.slices.worktrees.localBaseRefRefreshFailedDetailDirtyNamed',
            'The worktree at {{value0}} (where local {{value1}} is checked out) has uncommitted changes. Commit, stash, or discard those changes, then update local {{value1}} manually.',
            { value0: ownerWorktreePath, value1: result.localBranch }
          )
        : translate(
            'auto.store.slices.worktrees.localBaseRefRefreshFailedDetailDirty',
            'The worktree where local {{value0}} is checked out has uncommitted changes. Commit, stash, or discard those changes, then update local {{value0}} manually.',
            { value0: result.localBranch }
          )
    case 'skipped_not_fast_forward':
      return translate(
        'auto.store.slices.worktrees.localBaseRefRefreshFailedDetailNotFastForward',
        'Local {{value0}} does not exist or cannot be fast-forwarded cleanly from the remote base. Check for local-only commits before updating it manually.',
        { value0: result.localBranch }
      )
    case 'skipped_error':
      return translate(
        'auto.store.slices.worktrees.localBaseRefRefreshFailedDetailError',
        'Git returned an error while updating local {{value0}}. Check the repo for locked refs or unusual worktree state, then update local {{value0}} manually.',
        { value0: result.localBranch }
      )
    case 'updated':
      return ''
  }
}

// Why an allowlist, not quoting: the tab's shell may be bash, PowerShell, cmd, or WSL, and Git allows `;` in remote names.
const SHELL_SAFE_REMOTE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/** `origin/main` → `origin`; undefined when the base does not end in the local branch name. */
function remoteNameForBaseRef(result: LocalBaseRefRefreshResult): string | undefined {
  const shortBaseRef = result.baseRef.replace(/^refs\/remotes\//, '')
  const suffix = `/${result.localBranch}`
  return shortBaseRef.endsWith(suffix) && shortBaseRef.length > suffix.length
    ? shortBaseRef.slice(0, -suffix.length)
    : undefined
}

function unshallowCommand(result: LocalBaseRefRefreshResult): string {
  const remote = remoteNameForBaseRef(result)
  return remote ? `git fetch --unshallow ${remote}` : 'git fetch --unshallow'
}

/** The command only when every interpolated part is inert in any shell. */
function runnableUnshallowCommand(result: LocalBaseRefRefreshResult): string | undefined {
  const remote = remoteNameForBaseRef(result)
  return remote === undefined || SHELL_SAFE_REMOTE_NAME.test(remote)
    ? unshallowCommand(result)
    : undefined
}

function shallowTitle(branch: string): string {
  return translate(
    'auto.store.slices.worktrees.localBaseRefShallowTitle',
    "Couldn't update local {{value0}}",
    { value0: branch }
  )
}

function refreshFailureReason(result: LocalBaseRefRefreshResult): string {
  if (result.shallowHistory) {
    return translate(
      'auto.store.slices.worktrees.localBaseRefShallowReason',
      "Only part of this repo's history was downloaded. Download the rest so Orca can keep {{value0}} up to date.",
      { value0: result.localBranch }
    )
  }
  switch (result.status) {
    case 'skipped_dirty_worktree':
      return translate(
        'auto.store.slices.worktrees.localBaseRefNotUpdatedDirty',
        'Uncommitted changes in {{value0}}.',
        { value0: result.localBranch }
      )
    case 'skipped_not_fast_forward':
      return translate(
        'auto.store.slices.worktrees.localBaseRefNotUpdatedNotFastForward',
        'Local-only commits on {{value0}}.',
        { value0: result.localBranch }
      )
    case 'skipped_error':
    case 'updated':
      return translate('auto.store.slices.worktrees.localBaseRefNotUpdatedError', 'Git error.')
  }
}

function ShallowHistoryDetails({
  result,
  onStopChecking
}: {
  result: LocalBaseRefRefreshResult
  onStopChecking: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <p className="mt-1 text-popover-foreground/80 [overflow-wrap:anywhere]">
        {t(
          'auto.store.slices.worktrees.localBaseRefShallowDetail',
          "Your new workspace isn't affected. The download runs in a terminal and can take a while for large repos. Orca will try updating {{value0}} again the next time you create a workspace.",
          { value0: result.localBranch }
        )}
      </p>
      <LocalBaseRefCardDetailText text={unshallowCommand(result)} />
      <button
        type="button"
        className="mt-1 rounded-sm text-left text-popover-foreground/80 outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
        onClick={onStopChecking}
      >
        {stopCheckingLabel(result.localBranch, t)}
      </button>
    </>
  )
}

function stopRefreshingLocalBaseRef(
  closeToast: () => void,
  localBranch: string,
  updateSettings: AppState['updateSettings']
): void {
  void Promise.resolve(updateSettings({ refreshLocalBaseRefOnWorktreeCreate: false }))
    .then(() => {
      closeToast()
      toast.success(
        translate(
          'auto.store.slices.worktrees.localBaseRefRefreshTurnedOff',
          'Orca will no longer update local {{value0}}',
          { value0: localBranch }
        ),
        {
          description: translate(
            'auto.store.slices.worktrees.localBaseRefRefreshTurnedOffDescription',
            'Turn it back on in Settings › {{value0}}.',
            { value0: getKeepLocalMainUpToDateTitle() }
          )
        }
      )
    })
    .catch(() => {
      toast.error(
        translate(
          'auto.store.slices.worktrees.localBaseRefRefreshTurnOffFailed',
          'Could not turn off {{value0}}',
          { value0: getKeepLocalMainUpToDateTitle() }
        )
      )
    })
}

function showUnshallowLaunchFailure(command: string): void {
  toast.error(
    translate(
      'auto.store.slices.worktrees.localBaseRefUnshallowFailed',
      'Could not open a terminal for this workspace'
    ),
    {
      description: translate(
        'auto.store.slices.worktrees.localBaseRefUnshallowFailedDescription',
        'Run {{value0}} in a terminal in this repository instead.',
        { value0: command }
      )
    }
  )
}

const unshallowLaunchesInFlight = new Set<string>()

function runUnshallowInNewTerminalTab(
  target: string,
  closeToast: () => void,
  worktreeId: string,
  executionHostId: ExecutionHostId | undefined,
  command: string
): void {
  // Why per target: a second click, even on a re-shown toast, would race the first fetch for Git's shallow lock.
  if (unshallowLaunchesInFlight.has(target)) {
    return
  }
  unshallowLaunchesInFlight.add(target)
  const settle = (started: boolean): void => {
    unshallowLaunchesInFlight.delete(target)
    if (started) {
      closeToast()
    } else {
      showUnshallowLaunchFailure(command)
    }
  }
  // Why lazy: the terminal launchers import the store, which imports this slice.
  void Promise.all([
    import('@/lib/workspace/activation/worktree-activation'),
    import('@/lib/workspace/tabs/terminal-tab-create')
  ]).then(
    ([{ activateAndRevealWorktree }, { createNewTerminalTab }]) => {
      if (
        !activateAndRevealWorktree(worktreeId, executionHostId ? { executionHostId } : undefined)
      ) {
        settle(false)
        return
      }
      createNewTerminalTab(worktreeId, undefined, { command, onSettled: settle })
    },
    () => settle(false)
  )
}

export function showLocalBaseRefRefreshToast(
  result: LocalBaseRefRefreshResult | undefined,
  createdWorktree: Pick<Worktree, 'id' | 'repoId'> | undefined,
  deps: {
    updateSettings: AppState['updateSettings']
    executionHostId?: ExecutionHostId
    /** Where the create ran; Sync runs its Git there. */
    runtimeTarget?: RuntimeClientTarget
    /** The create also shows a failed-fetch card. */
    baseFetchFailed?: boolean
  }
): void {
  const { updateSettings, executionHostId, runtimeTarget, baseFetchFailed } = deps
  if (!result || result.status === 'updated') {
    return
  }

  // Why: one toast per host, repo and branch because creates toward one target share a run, so its result is one fact, not one per create.
  const host = runtimeTarget?.kind === 'environment' ? runtimeTarget.environmentId : 'local'
  const target = `local-base-ref-refresh-failed:${host}:${createdWorktree?.repoId ?? 'unknown'}:${result.localBranch}`
  // A card running Sync or Undo, or reporting the branch it made, stays until the user closes it.
  if (isLocalOnlyCardPinned(target)) {
    return
  }
  // Why: downloading history needs the remote that just failed; the next create reports it again.
  if (result.shallowHistory && baseFetchFailed) {
    if (hasOpenLocalBaseRefToast(target)) {
      dismissLocalBaseRefToast(target, openLocalBaseRefToastId(target))
    }
    return
  }
  if (
    result.status === 'skipped_not_fast_forward' &&
    result.localOnly &&
    !result.shallowHistory &&
    createdWorktree &&
    runtimeTarget
  ) {
    showLocalOnlyCommitsToast({
      target,
      repoId: createdWorktree.repoId,
      localBranch: result.localBranch,
      remoteBranch: shortRemoteBranch(result),
      localOnly: result.localOnly,
      runtimeTarget,
      worktreeId: createdWorktree.id,
      stopChecking: (closeToast) =>
        stopRefreshingLocalBaseRef(closeToast, result.localBranch, updateSettings)
    })
    return
  }
  const id = openLocalBaseRefToastId(target)
  const onDismiss = (): void => retireLocalBaseRefToast(target, id)
  const closeToast = (): void => dismissLocalBaseRefToast(target, id)
  // Why: a launch settles later; a newer result shown in place since then must stay up.
  const closeLaunchingResult = (): void => {
    if (isLocalBaseRefToastShowing(target, id, show)) {
      closeToast()
    }
  }
  const runnableCommand = result.shallowHistory ? runnableUnshallowCommand(result) : undefined

  const stopChecking = (): void =>
    stopRefreshingLocalBaseRef(closeToast, result.localBranch, updateSettings)
  const titleFormat = result.shallowHistory ? shallowTitle : notUpdatedTitle
  const reasonText = refreshFailureReason(result)
  const unshallowAction =
    createdWorktree && runnableCommand
      ? {
          label: translate('auto.store.slices.worktrees.localBaseRefUnshallow', 'Download'),
          tooltip: translate(
            'auto.store.slices.worktrees.localBaseRefUnshallowTooltip',
            'Runs {{value0}} in a terminal',
            { value0: runnableCommand }
          ),
          onClick: () =>
            runUnshallowInNewTerminalTab(
              target,
              closeLaunchingResult,
              createdWorktree.id,
              executionHostId,
              runnableCommand
            )
        }
      : undefined
  // Why info: the workspace was created fine; only the optional local-branch refresh was skipped.
  const variant = result.shallowHistory
    ? {
        tone: 'info' as const,
        reason: <span className="min-w-0 [overflow-wrap:anywhere]">{reasonText}</span>,
        details: <ShallowHistoryDetails result={result} onStopChecking={stopChecking} />,
        // Without a button, the command to run by hand must be in view.
        defaultOpen: !unshallowAction,
        action: unshallowAction
      }
    : {
        reason: <TruncatedLine text={reasonText} />,
        details: <LocalBaseRefCardDetailText text={localBaseRefRefreshFailureDetail(result)} />,
        action: {
          label: translate('auto.store.slices.worktrees.localBaseRefRefreshDisable', 'Disable'),
          tooltip: translate(
            'auto.store.slices.worktrees.localBaseRefRefreshDisableTooltip',
            'Stop checking {{value0}}',
            { value0: result.localBranch }
          ),
          onClick: stopChecking
        }
      }

  // Why re-shown on resize: Details grows the card and sonner only measures on show. It re-renders the
  // latest result, so a resize queued by an older result's card can't republish that result.
  const onResize = (): void => rerenderLocalBaseRefToast(target, id)
  const show = (): void => {
    // Why custom: the close and the action share the card's right edge, which sonner's floating close can't.
    // Infinity so create-time failures aren't buried; the opt-out lives here since the setting is opt-in.
    toast.custom(
      () => (
        <LocalBaseRefNotUpdatedCard
          key={result.shallowHistory ? 'shallow' : 'refresh'}
          title={<TextAroundName format={titleFormat} name={result.localBranch} />}
          titleText={titleFormat(result.localBranch)}
          reasonText={reasonText}
          {...variant}
          closeLabel={translate('auto.store.slices.worktrees.localBaseRefClose', 'Close')}
          onClose={closeToast}
          onResize={onResize}
        />
      ),
      // Why a width on the toast: sonner sizes only styled toasts on wide screens; its narrow-screen width still wins.
      {
        id,
        className: 'w-[var(--width)]',
        duration: Infinity,
        closeButton: false,
        dismissible: true,
        onDismiss
      }
    )
  }
  renderLocalBaseRefToast(target, id, show)
}
