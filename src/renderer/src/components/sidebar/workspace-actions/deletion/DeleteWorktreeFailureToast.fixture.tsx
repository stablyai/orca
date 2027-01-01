import { useEffect } from 'react'
import { toast } from 'sonner'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { Toaster } from '../../../ui/sonner'
import { showDeleteWorktreeFailureToast } from './delete-worktree-failure-toast'

function DeleteFailureToastStage({
  worktreeName,
  toastWidth,
  error
}: {
  worktreeName: string
  toastWidth?: string
  /** A raw failure with no force-delete offer; omitted shows the changed-files refusal. */
  error?: string
}): React.JSX.Element {
  useEffect(() => {
    showDeleteWorktreeFailureToast({
      error: error ?? 'branch has changes',
      canForceDelete: error === undefined,
      forceDeleteReason: error === undefined ? 'dirty' : null,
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
  }, [worktreeName, error])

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

const TIMED_OUT_NAME = 'STA-1234 [Bug]: Dictation leaves the car display stuck on listening'

export const gitTimedOut = defineFixture({
  width: 480,
  render: () => (
    <DeleteFailureToastStage
      worktreeName={TIMED_OUT_NAME}
      error={`Failed to delete worktree at /tmp/${TIMED_OUT_NAME}. git timed out.`}
    />
  ),
  interact: async () => {
    await waitFor(() => document.querySelector('[data-sonner-toast][data-mounted="true"]'))
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
})
