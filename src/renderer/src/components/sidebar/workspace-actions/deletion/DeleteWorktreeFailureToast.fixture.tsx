import { useEffect } from 'react'
import { toast } from 'sonner'
import { formatArchiveHookFailure } from '#shared/worktree/removal/archive-hook-removal-gate'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { Toaster } from '../../../ui/sonner'
import { showDeleteWorktreeFailureToast } from './delete-worktree-failure-toast'

function DeleteFailureToastStage({
  worktreeName,
  toastWidth,
  scriptError
}: {
  worktreeName: string
  toastWidth?: string
  scriptError?: string
}): React.JSX.Element {
  useEffect(() => {
    showDeleteWorktreeFailureToast({
      error: scriptError ?? 'branch has changes',
      canForceDelete: !scriptError,
      forceDeleteReason: scriptError ? null : 'dirty',
      canWaiveArchiveHook: Boolean(scriptError),
      onRunScriptAgain: () => {},
      onViewChanges: () => {},
      onForceDelete: () => {},
      onAlwaysForceDelete: async () => {},
      onDeleteAnyway: () => {},
      worktreeId: `orca::/tmp/${worktreeName}`,
      worktreeName
    })
    return () => {
      toast.dismiss()
    }
  }, [worktreeName, scriptError])

  const offset = { top: '24px', left: '16px' }
  const toastStyle: (React.CSSProperties & Record<`--${string}`, string>) | undefined = toastWidth
    ? {
        '--normal-bg': 'var(--notice-surface)',
        '--normal-text': 'var(--popover-foreground)',
        '--normal-border': 'var(--notice-border)',
        '--border-radius': 'var(--radius)',
        '--width': toastWidth
      }
    : undefined

  return (
    <>
      <div className="h-[220px]" />
      <Toaster
        position="top-left"
        offset={offset}
        mobileOffset={offset}
        closeButton
        toastOptions={{ className: 'font-sans text-sm' }}
        {...(toastStyle ? { style: toastStyle } : {})}
      />
    </>
  )
}

async function waitFor<T>(find: () => T | null | undefined): Promise<T> {
  const deadline = performance.now() + 3000
  for (;;) {
    const found = find()
    if (found) {
      return found
    }
    if (performance.now() > deadline) {
      throw new Error('Timed out waiting for fixture element')
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

export const shortWorkspaceName = defineFixture({
  width: 480,
  render: () => <DeleteFailureToastStage worktreeName="seahare-53" />,
  interact: async () => {
    await waitFor(() => document.querySelector('[data-sonner-toast][data-mounted="true"]'))
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
})

export const scriptFailed = defineFixture({
  width: 480,
  render: () => (
    <DeleteFailureToastStage
      worktreeName="seahare-53"
      scriptError={formatArchiveHookFailure({
        worktreePath: '/tmp/seahare-53',
        outcome: 'exited',
        exitCode: 7,
        output: 'boom'
      })}
    />
  ),
  interact: async () => {
    await waitFor(() => document.querySelector('[data-sonner-toast][data-mounted="true"]'))
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
})

export const dirtyWorkspace = defineFixture({
  width: 480,
  render: () => <DeleteFailureToastStage worktreeName="Fix dictation bubble position" />,
  interact: async () => {
    await waitFor(() => document.querySelector('[data-sonner-toast][data-mounted="true"]'))
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
})

export const longWorkspaceName = defineFixture({
  width: 480,
  render: () => (
    <DeleteFailureToastStage worktreeName="Fix dictation bubble position across multiple HiDPI monitors on macOS and Linux" />
  ),
  interact: async () => {
    await waitFor(() => document.querySelector('[data-sonner-toast][data-mounted="true"]'))
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
})
