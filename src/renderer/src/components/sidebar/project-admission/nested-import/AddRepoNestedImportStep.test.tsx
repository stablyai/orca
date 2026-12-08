// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { NestedRepoScanResult } from '../../../../../../shared/project/groups/project-group-types'
import { AddRepoNestedImportStep } from './AddRepoNestedImportStep'

afterEach(() => {
  cleanup()
})

function makeScan(overrides: Partial<NestedRepoScanResult> = {}): NestedRepoScanResult {
  return {
    selectedPath: '/workspace/root',
    selectedPathKind: 'git_repo',
    repos: [
      { path: '/workspace/root/tools', displayName: 'tools', depth: 1 },
      { path: '/workspace/root/documentation/spec_a', displayName: 'spec_a', depth: 2 }
    ],
    truncated: false,
    timedOut: false,
    stopped: false,
    durationMs: 10,
    maxDepth: 3,
    maxRepos: 100,
    timeoutMs: 15_000,
    ...overrides
  }
}

function renderStep(args: {
  scan: NestedRepoScanResult
  selectedPaths: Set<string>
  onOpenAsFolder?: () => void
  onImport?: (mode: 'project' | 'group' | 'separate') => void
}) {
  return render(
    <TooltipProvider>
      <Dialog open>
        <DialogContent>
          <AddRepoNestedImportStep
            scan={args.scan}
            groupName="root"
            selectedPaths={args.selectedPaths}
            isAdding={false}
            scanInProgress={false}
            onGroupNameChange={vi.fn()}
            onSelectedPathsChange={vi.fn()}
            onImport={args.onImport ?? vi.fn()}
            onOpenAsFolder={args.onOpenAsFolder ?? vi.fn()}
            onStopScan={vi.fn()}
          />
        </DialogContent>
      </Dialog>
    </TooltipProvider>
  )
}

describe('AddRepoNestedImportStep', () => {
  it('renders git-root copy and always shows Add root repo only even with nested repos selected', () => {
    const onOpenAsFolder = vi.fn()
    const scan = makeScan({ selectedPathKind: 'git_repo' })
    renderStep({
      scan,
      selectedPaths: new Set(scan.repos.map((r) => r.path)),
      onOpenAsFolder
    })

    expect(screen.getByText('Group these repositories?')).toBeTruthy()
    expect(screen.getByText('Found 2 nested repositories in /workspace/root.')).toBeTruthy()
    expect(
      screen.getByText(
        'Recommended when these repositories belong together. Orca creates one Git-rooted project with the root repository and selected nested repositories.'
      )
    ).toBeTruthy()

    const rootOnlyButton = screen.getByRole('button', { name: 'Add root repo only' })
    expect(rootOnlyButton).toBeTruthy()
    expect((rootOnlyButton as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(rootOnlyButton)
    expect(onOpenAsFolder).toHaveBeenCalledTimes(1)
  })

  it('shows git-root no-selection hint when zero nested repos are selected', () => {
    const scan = makeScan({
      selectedPathKind: 'git_repo',
      repos: [{ path: '/workspace/root/tools', displayName: 'tools', depth: 1 }]
    })
    renderStep({
      scan,
      selectedPaths: new Set()
    })

    expect(screen.getByText('Found 1 nested repository in /workspace/root.')).toBeTruthy()
    expect(
      screen.getByText(
        'No nested repositories are selected. Add only the root repository as a single-repo project.'
      )
    ).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add root repo only' })).toBeTruthy()
  })

  it('preserves plain-folder copy and hides Open as Folder while repos remain selected', () => {
    const scan = makeScan({ selectedPathKind: 'non_git_folder' })
    renderStep({
      scan,
      selectedPaths: new Set(scan.repos.map((r) => r.path))
    })

    expect(screen.getByText('Import repositories from folder')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Add root repo only' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Open as Folder' })).toBeNull()
  })
})
