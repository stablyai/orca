// @vitest-environment happy-dom
// A stopped WSL distro's kept rows stay listed in the pick step, locked, instead of vanishing (E9).
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { WorkspaceCleanupCandidate } from '../../../../../shared/workspace-cleanup/workspace-cleanup'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Dialog } from '@/components/ui/dialog'
import {
  DEFAULT_WORKSPACE_CLEANUP_PICK_VIEW,
  WorkspaceCleanupPickStep
} from './workspace-cleanup-pick-step'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// Synthetic data only.
const kept: WorkspaceCleanupCandidate = {
  worktreeId: 'wsl-repo::/home/sample/wsl-wt',
  repoId: 'wsl-repo',
  repoName: 'wsl-repo',
  connectionId: null,
  executionHostId: 'local',
  displayName: 'wsl-wt',
  branch: 'wsl-wt',
  path: '/home/sample/wsl-wt',
  reasons: [],
  blockers: ['wsl-stopped'],
  lastActivityAt: 0,
  localContext: {
    terminalTabCount: 0,
    cleanEditorTabCount: 0,
    browserTabCount: 0,
    diffCommentCount: 0,
    newestDiffCommentAt: null
  },
  git: { clean: true, upstreamAhead: 0, upstreamBehind: 0, checkedAt: 0 },
  fingerprint: 'wsl-wt'
}

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

it("lists a stopped distro's kept row locked, never as an empty scan", () => {
  const noop = (): void => {}
  act(() =>
    root.render(
      <TooltipProvider>
        <Dialog open>
          <WorkspaceCleanupPickStep
            candidates={[kept]}
            now={0}
            loading={false}
            view={DEFAULT_WORKSPACE_CLEANUP_PICK_VIEW}
            onViewChange={noop}
            selectedIds={new Set()}
            setSelectedIds={noop}
            setBulkPickedIds={noop}
            deletionPhaseByIdentity={{}}
            rowFailures={{}}
            deleteBlocked={false}
            header={{}}
            onClose={noop}
            onDelete={noop}
            onDeleteAnyway={noop}
          />
        </Dialog>
      </TooltipProvider>
    )
  )
  const text = container.textContent ?? ''
  expect(text).toContain('wsl-wt')
  expect(text).toContain('WSL distro unavailable')
  expect(text).not.toContain('No workspaces found.')
  const checkboxes = [...container.querySelectorAll('[role="checkbox"]')]
  expect(checkboxes.every((box) => box.hasAttribute('disabled'))).toBe(true)
})
