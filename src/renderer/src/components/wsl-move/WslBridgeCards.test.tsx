// @vitest-environment happy-dom
// The bridge cards take their turns in wsl-sidebar-ask-order.ts: move prompt, then the
// Windows-drive runtime ask, then the removal notice; a busy card keeps its slot until it hides.
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WslBridgeMovePrompt } from './wsl-bridge-move-prompt-eligibility'
import type { WslBridgeRemovalNotice } from './wsl-bridge-removal-notice-eligibility'
import { useWslSidebarAskTurn } from './wsl-sidebar-ask-order'
import WslBridgeCards from './WslBridgeCards'
import type * as RemovalNotices from './WslBridgeRemovalNotices'

type RemovalNoticesModule = typeof RemovalNotices

const shared = vi.hoisted(() => {
  const cards: { prompts: WslBridgeMovePrompt[]; notices: WslBridgeRemovalNotice[] } = {
    prompts: [],
    notices: []
  }
  return cards
})

vi.mock('@/store', () => {
  const state = { repos: [], folderWorkspaces: [], settings: {}, updateSettings: () => {} }
  const useAppStore = Object.assign((select: (s: typeof state) => unknown) => select(state), {
    getState: () => state
  })
  return { useAppStore }
})
vi.mock('../../runtime/hosts/wsl/use-wsl-hosts-enabled', () => ({
  useWslHostsAcceptNewWork: () => true
}))
vi.mock('./wsl-bridge-distro-registry', () => ({
  useWslBridgeDistroRegistry: (select: (s: { registry: null }) => unknown) =>
    select({ registry: null }),
  useWslBridgeDistroRegistryRefresh: () => {},
  refreshWslBridgeDistroRegistry: () => {}
}))
vi.mock('./WslBridgeMovePrompts', () => ({
  useWslBridgeMovePrompts: () => shared.prompts,
  WslBridgeMovePromptCard: () => <div data-testid="move-prompt" />
}))
vi.mock('./WslBridgeRemovalNotices', async (importOriginal) => ({
  ...(await importOriginal<RemovalNoticesModule>()),
  useWslBridgeRemovalNotices: () => shared.notices
}))
// A Move… that never settles keeps the notice busy.
vi.mock('./wsl-bridge-move-distro', () => ({
  moveWslBridgeDistro: () => new Promise<void>(() => {})
}))

function DriveRuntimeAsk({ wants }: { wants: boolean }): React.JSX.Element | null {
  return useWslSidebarAskTurn('wsl-drive-runtime', wants) ? <div data-testid="drive-ask" /> : null
}

function Sidebar({ driveWants }: { driveWants: boolean }): React.JSX.Element {
  return (
    <>
      <WslBridgeCards />
      <DriveRuntimeAsk wants={driveWants} />
    </>
  )
}

const prompt: WslBridgeMovePrompt = { distro: 'Ubuntu', projects: 1 }
const declined: WslBridgeRemovalNotice = {
  distro: 'Debian',
  key: 'distro:debian:declined',
  projects: 2,
  cohort: 'declined'
}
const shown = (): string[] =>
  ['move-prompt', 'drive-ask', 'wsl-bridge-removal-notice'].filter((id) => screen.queryByTestId(id))

afterEach(() => {
  cleanup()
  shared.prompts = []
  shared.notices = []
})

describe('WslBridgeCards ask turns', () => {
  it('shows the move prompt first, then the drive-runtime ask, then the removal notice', () => {
    shared.prompts = [prompt]
    shared.notices = [declined]
    const { rerender } = render(<Sidebar driveWants />)
    expect(shown()).toEqual(['move-prompt'])

    shared.prompts = []
    rerender(<Sidebar driveWants />)
    expect(shown()).toEqual(['drive-ask'])

    rerender(<Sidebar driveWants={false} />)
    expect(shown()).toEqual(['wsl-bridge-removal-notice'])
  })

  it('keeps the slot while a notice is busy, and releases it once the notice hides', () => {
    shared.notices = [declined]
    const { rerender } = render(<Sidebar driveWants={false} />)
    fireEvent.click(screen.getByRole('button', { name: 'Move…' }))

    rerender(<Sidebar driveWants />)
    expect(shown()).toEqual(['wsl-bridge-removal-notice'])

    shared.notices = []
    rerender(<Sidebar driveWants />)
    expect(shown()).toEqual(['drive-ask'])
  })
})
