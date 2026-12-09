// @vitest-environment happy-dom
// STA-25140: a window focus re-reads the WSL registry only while a bridge card could show, and an
// unchanged answer keeps the registry's identity, so app switches don't re-walk the catalog.
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WslBridgeDistroRegistration } from '../../../../shared/wsl-move/wsl-bridge-distro-registration'
import type * as PromptEligibility from './wsl-bridge-move-prompt-eligibility'
import type * as NoticeEligibility from './wsl-bridge-removal-notice-eligibility'
import { useWslBridgeDistroRegistry } from './wsl-bridge-distro-registry'
import { wslBridgeMovePrompts } from './wsl-bridge-move-prompt-eligibility'
import { wslBridgeRemovalNotices } from './wsl-bridge-removal-notice-eligibility'
import WslBridgeCards from './WslBridgeCards'

const store = vi.hoisted(() => {
  const settings: Record<string, unknown> = {}
  return {
    state: {
      repos: [{ id: 'r1', path: '\\\\wsl.localhost\\Ubuntu\\home\\u\\a' }],
      folderWorkspaces: [],
      wslHostStatuses: {},
      settings,
      updateSettings: () => Promise.resolve()
    }
  }
})

vi.mock('@/store', () => {
  const useAppStore = Object.assign(
    (select: (s: typeof store.state) => unknown) => select(store.state),
    { getState: () => store.state }
  )
  return { useAppStore }
})
vi.mock('../../runtime/hosts/wsl/use-wsl-hosts-enabled', () => ({
  useWslHostsAcceptNewWork: () => false
}))
vi.mock('./wsl-bridge-move-prompt-eligibility', async (importOriginal) => {
  const actual = await importOriginal<typeof PromptEligibility>()
  return { ...actual, wslBridgeMovePrompts: vi.fn(actual.wslBridgeMovePrompts) }
})
vi.mock('./wsl-bridge-removal-notice-eligibility', async (importOriginal) => {
  const actual = await importOriginal<typeof NoticeEligibility>()
  return { ...actual, wslBridgeRemovalNotices: vi.fn(actual.wslBridgeRemovalNotices) }
})

type Read = (request?: { fresh?: boolean }) => Promise<WslBridgeDistroRegistration[] | null>
const ubuntu: WslBridgeDistroRegistration = { name: 'Ubuntu', version: 2 }
const debian: WslBridgeDistroRegistration = { name: 'Debian', version: 2 }

function mount(read: Read): void {
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { wslMove: { distroRegistrations: read } }
  })
  render(<WslBridgeCards />)
}

async function focusWindow(): Promise<void> {
  await act(async () => {
    window.dispatchEvent(new Event('focus'))
  })
}

beforeEach(() => {
  // Switch off: Ubuntu's bridge project gets the "Turn on WSL hosts" notice.
  store.state.settings = { experimentalWslHosts: false }
  useWslBridgeDistroRegistry.setState({ registry: null })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('WslBridgeCards registry focus reads', () => {
  it('keeps the registry and both eligibility memos across 20 focuses with the same answer', async () => {
    const read = vi.fn<Read>().mockResolvedValue([ubuntu])
    mount(read)
    await waitFor(() => expect(useWslBridgeDistroRegistry.getState().registry).not.toBeNull())
    expect(screen.getByTestId('wsl-bridge-removal-notice')).toBeTruthy()
    const registry = useWslBridgeDistroRegistry.getState().registry
    let identityChanges = 0
    const stop = useWslBridgeDistroRegistry.subscribe((s, prev) => {
      identityChanges += s.registry === prev.registry ? 0 : 1
    })
    vi.mocked(wslBridgeMovePrompts).mockClear()
    vi.mocked(wslBridgeRemovalNotices).mockClear()

    for (let i = 0; i < 20; i++) {
      await focusWindow()
    }
    stop()

    // The card shows, so every focus still asks main; main's shared minute keeps that cheap.
    expect(read).toHaveBeenCalledTimes(21)
    expect(identityChanges).toBe(0)
    expect(useWslBridgeDistroRegistry.getState().registry).toBe(registry)
    expect(wslBridgeMovePrompts).not.toHaveBeenCalled()
    expect(wslBridgeRemovalNotices).not.toHaveBeenCalled()
  })

  it('asks main nothing on focus once no card or notice can show', async () => {
    store.state.settings = {
      experimentalWslHosts: false,
      wslBridgeRemovalNoticesDismissed: ['distro:ubuntu:switch-off']
    }
    const read = vi.fn<Read>().mockResolvedValue([ubuntu])
    mount(read)
    await waitFor(() => expect(useWslBridgeDistroRegistry.getState().registry).not.toBeNull())
    expect(screen.queryByTestId('wsl-bridge-removal-notice')).toBeNull()

    for (let i = 0; i < 5; i++) {
      await focusWindow()
    }

    expect(read).toHaveBeenCalledTimes(1)
  })

  it("re-reads on focus while only the registry hides a card, so a re-registered distro's card returns", async () => {
    const read = vi.fn<Read>().mockResolvedValueOnce([debian]).mockResolvedValue([ubuntu, debian])
    mount(read)
    await waitFor(() => expect(useWslBridgeDistroRegistry.getState().registry).not.toBeNull())
    expect(screen.queryByTestId('wsl-bridge-removal-notice')).toBeNull()

    await focusWindow()

    await waitFor(() => expect(screen.getByTestId('wsl-bridge-removal-notice')).toBeTruthy())
    expect(read).toHaveBeenCalledTimes(2)
  })
})
