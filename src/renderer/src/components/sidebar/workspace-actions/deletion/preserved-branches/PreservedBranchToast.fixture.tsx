import { useEffect } from 'react'
import { toast } from 'sonner'
import { defineFixture } from '../../../../../component-fixtures/component-fixture'
import { Toaster } from '../../../../ui/sonner'
import { showPreservedBranchToast } from './preserved-branch-toast'

const LONG_BRANCH = 'AmethystLiang/should-show-child-lineage-relationship'
const LONG_WORKTREE = 'should-show-child-lineage-relationship'

function PreservedBranchToastStage({
  branch,
  displayName,
  isMainWorktree = false,
  expectedHead = 'abc1234',
  heightClass = 'h-[260px]',
  toastWidth
}: {
  branch: string
  displayName?: string
  isMainWorktree?: boolean
  expectedHead?: string
  heightClass?: string
  toastWidth?: string
}): React.JSX.Element {
  useEffect(() => {
    showPreservedBranchToast(
      {
        preservedBranch: {
          branchName: branch,
          ...(expectedHead ? { head: expectedHead } : {})
        }
      },
      displayName !== undefined || isMainWorktree
        ? { displayName: displayName ?? '', isMainWorktree }
        : undefined,
      () => {},
      async () => {}
    )
    return () => {
      toast.dismiss()
    }
  }, [branch, displayName, isMainWorktree, expectedHead])

  const offset = { top: '84px', left: '16px' }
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
      <div className={heightClass} />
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

export const longBranch = defineFixture({
  width: 480,
  render: () => <PreservedBranchToastStage branch={LONG_BRANCH} displayName={LONG_WORKTREE} />,
  interact: async () => {
    await waitFor(() => document.querySelector('[data-sonner-toast][data-mounted="true"]'))
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
})

export const longBranchTooltip = defineFixture({
  width: 480,
  render: () => <PreservedBranchToastStage branch={LONG_BRANCH} displayName={LONG_WORKTREE} />,
  interact: async () => {
    const chip = await waitFor(() =>
      document.querySelector<HTMLElement>('[data-sonner-toast][data-mounted="true"] code')
    )
    await new Promise((resolve) => setTimeout(resolve, 300))
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    chip.focus()
    await waitFor(() => document.querySelector('[data-slot="tooltip-content"]'))
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
})

export const longBranch300 = defineFixture({
  width: 340,
  render: () => (
    <PreservedBranchToastStage
      branch={LONG_BRANCH}
      displayName={LONG_WORKTREE}
      toastWidth="300px"
    />
  ),
  interact: async () => {
    await waitFor(() => document.querySelector('[data-sonner-toast][data-mounted="true"]'))
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
})

export const longBranch244 = defineFixture({
  width: 340,
  render: () => (
    <PreservedBranchToastStage
      branch={LONG_BRANCH}
      displayName={LONG_WORKTREE}
      toastWidth="244px"
    />
  ),
  interact: async () => {
    await waitFor(() => document.querySelector('[data-sonner-toast][data-mounted="true"]'))
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
})

export const longBranchMenuOpen = defineFixture({
  width: 480,
  render: () => (
    <PreservedBranchToastStage
      branch={LONG_BRANCH}
      displayName={LONG_WORKTREE}
      heightClass="h-[300px]"
    />
  ),
  interact: async () => {
    const trigger = await waitFor(() =>
      document.querySelector<HTMLButtonElement>(
        '[data-sonner-toast][data-mounted="true"] [data-slot="dropdown-menu-trigger"]'
      )
    )
    await new Promise((resolve) => setTimeout(resolve, 300))
    trigger.focus()
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await waitFor(() => document.querySelector('[data-radix-menu-content]'))
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
})

export const shortBranchWorkspace = defineFixture({
  width: 480,
  render: () => <PreservedBranchToastStage branch="fix/typo" displayName="orca" isMainWorktree />,
  interact: async () => {
    await waitFor(() => document.querySelector('[data-sonner-toast][data-mounted="true"]'))
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
})
