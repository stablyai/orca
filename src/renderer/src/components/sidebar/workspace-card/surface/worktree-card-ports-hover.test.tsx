// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import WorktreeCard from './WorktreeCard'

beforeAll(async () => {
  await import('../details/WorktreeCardHoverContent')
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

let pointerX = 0
async function restOn(target: HTMLElement): Promise<void> {
  pointerX += 10
  fireEvent.pointerMove(target, { pointerType: 'mouse', clientX: pointerX, buttons: 0 })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000)
  })
}

it.each(['v1', 'v2'] as const)('isolates the %s ports hover from card details', async (style) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const worktree = makeWorktree({
    id: 'repo1::/tmp/wt',
    repoId: TEST_REPO.id,
    displayName: 'Preview'
  })
  const { id, repoId, path, displayName } = worktree
  useAppStore.setState({
    settings: { ...getDefaultSettings('/home/test'), compactWorktreeCards: true },
    worktreeCardsIntroChoice: style,
    worktreeCardProperties: ['ports', 'status'],
    repos: [TEST_REPO],
    worktreesByRepo: { [repoId]: [worktree] }
  })
  render(
    <TooltipProvider>
      <WorktreeCard worktree={worktree} repo={TEST_REPO} isActive={false} />
    </TooltipProvider>
  )
  expect(screen.queryByRole('button', { name: /live port/ })).toBeNull()
  act(() => {
    useAppStore.getState().setWorkspacePortScan({
      key: 'local',
      result: {
        platform: 'unknown',
        scannedAt: 1,
        ports: [
          {
            kind: 'workspace',
            id: 'preview',
            owner: { worktreeId: id, repoId, displayName, path, confidence: 'cwd' },
            bindHost: '127.0.0.1',
            connectHost: '127.0.0.1',
            port: 3102,
            protocol: 'http'
          }
        ]
      }
    })
  })
  const plug = screen.getByRole('button', { name: '1 live port' })
  fireEvent.pointerOver(plug, { pointerType: 'mouse' })
  await restOn(plug)
  const copy = screen.getByRole('button', { name: 'Copy 127.0.0.1:3102' })
  fireEvent.pointerOut(plug, { pointerType: 'mouse', relatedTarget: copy })
  await restOn(copy)
  expect(screen.getByText('127.0.0.1:3102')).toBeTruthy()
  expect(screen.getAllByText('Preview')).toHaveLength(1)

  // Compact uses the whole card's hover, including its title and a single ports section.
  act(() => useAppStore.setState({ worktreeCardsIntroChoice: 'classic' }))
  expect(screen.queryByText('127.0.0.1:3102')).toBeNull()
  const compactPlug = screen.getByRole('button', { name: '1 live port' })
  fireEvent.pointerOver(compactPlug, { pointerType: 'mouse' })
  await restOn(compactPlug)
  expect(screen.getByText('127.0.0.1:3102')).toBeTruthy()
  expect(screen.getAllByText('Preview')).toHaveLength(2)
})
