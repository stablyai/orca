// @vitest-environment happy-dom
// Repair shows only on the two refusals it can fix: the move's Windows-Git worktree records and a
// C:\ project's WSL-made worktrees. Every other reason keeps its text and gets no button.
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WslMovePreview } from '../../../../shared/wsl-move/wsl-move-driver-types'
import type { WslDriveProjectBlocker } from '../../../../shared/wsl-move/wsl-drive-project-types'
import { WslDriveProjectBlockers } from '../wsl-drive-project/WslDriveProjectBlockers'
import { WslMoveNotMovingList } from './WslMoveNotMovingList'
import { wslMoveNotMovingLines } from './WslMovePreviewBody'
import { wslWorktreeRepairBlockedMessage } from './wsl-worktree-repair-feedback'

afterEach(cleanup)

const REASONS = [
  'windows-drive',
  'mixed-locations',
  'not-local',
  'windows-git-worktrees',
  'windows-git-dir',
  'git-unreadable',
  'mapped-drive-unverifiable'
]

const buttons = (container: HTMLElement): string[] =>
  [...container.querySelectorAll('button')].map((button) => button.textContent ?? '')

describe('the move dialog’s Not moving list', () => {
  const preview: WslMovePreview = {
    outcome: 'refused',
    code: 'wsl_move_nothing_new',
    refused: [
      ...REASONS.map((reason) => ({
        kind: 'repo' as const,
        id: reason,
        reason
      })),
      {
        kind: 'folder-workspace',
        id: 'folder',
        reason: 'windows-git-worktrees'
      }
    ]
  }

  it('offers Repair only on a repo refused for Windows-Git worktree records', () => {
    const onRepair = vi.fn(async () => {})
    const lines = wslMoveNotMovingLines(preview, (ref) => ref.id, 'Ubuntu')
    const { container } = render(
      <WslMoveNotMovingList lines={lines} distro="Ubuntu" onRepair={onRepair} />
    )
    expect(lines.filter((line) => line.repairRepoId).map((line) => line.name)).toEqual([
      'windows-git-worktrees'
    ])
    expect(buttons(container)).toEqual(['Repair'])
  })

  it('asks before repairing, saying the worktrees stop working from Windows until the move', () => {
    const onRepair = vi.fn(async () => {})
    const lines = wslMoveNotMovingLines(preview, (ref) => ref.id, 'Ubuntu')
    const { container, getByRole } = render(
      <WslMoveNotMovingList lines={lines} distro="Ubuntu" onRepair={onRepair} />
    )
    fireEvent.click(getByRole('button', { name: 'Repair' }))
    expect(onRepair).not.toHaveBeenCalled()
    expect(getByRole('alert').textContent).toContain(
      'Git for Windows and Quibo on this computer can’t use them'
    )
    fireEvent.click(getByRole('button', { name: 'Cancel' }))
    expect(buttons(container)).toEqual(['Repair'])
    fireEvent.click(getByRole('button', { name: 'Repair' }))
    fireEvent.click(getByRole('button', { name: 'Repair for the move' }))
    expect(onRepair).toHaveBeenCalledWith('windows-git-worktrees')
  })

  it('gives the text-only refusals a next step', () => {
    const lines = wslMoveNotMovingLines(preview, (ref) => ref.id, 'Ubuntu')
    const why = (name: string): string => lines.find((line) => line.name === name)?.why ?? ''
    expect(why('windows-git-dir')).toContain('git worktree repair')
    expect(why('mapped-drive-unverifiable')).toContain('File Explorer')
  })
})

describe('a C:\\ project’s Git blockers', () => {
  const blockers: WslDriveProjectBlocker[] = [
    { kind: 'not-wsl-runtime' },
    { kind: 'runtime-needs-repair' },
    { kind: 'not-windows-drive', repoId: 'a' },
    { kind: 'windows-git-missing' },
    {
      kind: 'wsl-authored-worktrees',
      repoId: 'b',
      paths: ['/mnt/c/src/app-wt']
    },
    { kind: 'worktree-folder-in-distro', repoId: 'c' }
  ]

  it('offers Repair only for worktrees WSL Git made', () => {
    const onRepair = vi.fn(async () => {})
    const { container, getByRole } = render(
      <WslDriveProjectBlockers blockers={blockers} onRepair={onRepair} />
    )
    expect(buttons(container)).toEqual(['Repair'])
    fireEvent.click(getByRole('button', { name: 'Repair' }))
    expect(onRepair).toHaveBeenCalledWith('b')
  })
})

describe('when Repair can’t fix every record', () => {
  it('names each one and never advises a blanket prune', () => {
    const message = wslWorktreeRepairBlockedMessage({
      outcome: 'blocked',
      createdBy: 'git-for-windows',
      records: [
        { path: 'W:/gone', reason: 'missing' },
        { path: 'W:/taken', reason: 'other-repo' }
      ]
    })
    expect(message).toContain('W:/gone (its folder is gone)')
    expect(message).toContain('W:/taken (its folder now holds another repository’s worktree)')
    expect(message).toContain('git worktree remove --force')
    expect(message).not.toContain('prune')
  })

  it('never calls a folder it can’t read gone', () => {
    const message = wslWorktreeRepairBlockedMessage({
      outcome: 'blocked',
      createdBy: 'wsl-git',
      records: [{ path: '/mnt/c/src/locked', reason: 'unreadable' }]
    })
    expect(message).toContain('/mnt/c/src/locked (Quibo can’t access its folder)')
    expect(message).not.toContain('/mnt/c/src/locked (its folder is gone)')
  })

  it('drops the prune advice from the move dialog’s refusal', () => {
    const lines = wslMoveNotMovingLines(
      {
        outcome: 'refused',
        code: 'wsl_move_nothing_new',
        refused: [{ kind: 'repo', id: 'a', reason: 'windows-git-worktrees' }]
      },
      (ref) => ref.id,
      'Ubuntu'
    )
    expect(lines[0].why).not.toContain('prune')
  })
})
