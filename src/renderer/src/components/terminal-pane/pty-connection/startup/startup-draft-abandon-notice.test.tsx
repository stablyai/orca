// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Toaster, toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { TUI_AGENT_CONFIG } from '../../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { bindStartupDraftPaste } from './startup-draft-paste'

const writeClipboardText = vi.fn(async () => undefined)
const initialStore = useAppStore.getState()

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      disconnect(): void {}
    }
  )
  Object.assign(window, { api: { ui: { writeClipboardText }, telemetryTrack: async () => {} } })
  render(<Toaster closeButton />)
})

afterEach(() => {
  act(() => {
    toast.dismiss()
    vi.runAllTimers()
  })
  cleanup()
  useAppStore.setState(initialStore, true)
  Reflect.deleteProperty(window, 'api')
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('keeps the only copy of an abandoned startup draft until it is dismissed', () => {
  const transport = { getPtyId: () => 'pty-1' }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the tab fields the notice reads
  const tabsByWorktree = {
    'wt-1': [{ id: 'tab-1', ptyId: 'pty-1' }]
  } as unknown as typeof initialStore.tabsByWorktree
  useAppStore.setState({ tabsByWorktree, activeWorktreeId: 'wt-1' })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields bindStartupDraftPaste reads
  const session = {
    pane: { id: 1 },
    deps: {
      paneTransportsRef: { current: new Map([[1, transport]]) },
      worktreeId: 'wt-1',
      tabId: 'tab-1'
    },
    transport,
    disposed: false,
    ownsStartupDraftPaste: true,
    startupDraftAgent: 'ouro',
    startupDraftPrompt: 'my long draft',
    startupDraftAgentConfig: TUI_AGENT_CONFIG.ouro
  } as unknown as ConnectPanePtySession

  bindStartupDraftPaste(session)
  // The agent never reports ready; ten minutes is past its deadline and any default toast lifetime.
  for (let minute = 0; minute < 10; minute++) {
    act(() => vi.advanceTimersByTime(60_000))
  }

  fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
  expect(writeClipboardText).toHaveBeenCalledWith('my long draft')
})
