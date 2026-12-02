// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { setFitOverride } from '@/lib/pane-manager/terminal-fit/mobile-fit-overrides'
import {
  REMOTE_PROGRAM_REDRAW_RESTORE_MS,
  bindRemoteProgramRedraw
} from '../pty-connection/geometry/remote-program-redraw'
import {
  PROGRAM_REDRAW_VEIL_QUIET_MS,
  PROGRAM_REDRAW_VEIL_RESTORE_MAX_MS
} from '../pty-connection/geometry/program-redraw-veil'
import type { ConnectPanePtySession } from '../pty-connection/connect-pane-pty-session'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { usePaneScrollbackClear } from './use-pane-scrollback-clear'
import {
  SCROLLBACK_CLEAR_REDRAW_OPTIONS,
  SCROLLBACK_CLEAR_REDRAW_REASON
} from './scrollback-clear-program-redraw'

const clearTerminalScrollbackAndFollowOutput = vi.hoisted(() => vi.fn())
vi.mock('@/lib/pane-manager/terminal-scroll/terminal-scrollback-clear', () => ({
  clearTerminalScrollbackAndFollowOutput
}))
vi.mock('./terminal-scrollback-ref-hydration', () => ({
  clearRetainedInlineScrollback: (layout: unknown) => layout
}))
const isWebRuntimeSessionActive = vi.hoisted(() => vi.fn(() => true))
vi.mock('@/runtime/web-session-tabs-sync/identity/web-runtime-session-environment', () => ({
  isWebRuntimeSessionActive
}))

const REMOTE_PTY = toRemoteRuntimePtyId('term-1', 'hetzner')
const LOCAL_PTY = 'pty-local-1'
const PANE = { id: 7, leafId: 'leaf-7', terminal: {} } as unknown as ManagedPane

let resolveHostClear: (response: unknown) => void
let rejectHostClear: (error: unknown) => void
const runtimeCall = vi.fn()
const ptyClearBuffer = vi.fn()

beforeEach(() => {
  runtimeCall.mockReset().mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        resolveHostClear = resolve
        rejectHostClear = reject
      })
  )
  ptyClearBuffer.mockReset()
  isWebRuntimeSessionActive.mockReset().mockReturnValue(true)
  ;(window as unknown as { api: unknown }).api = {
    runtimeEnvironments: { call: runtimeCall },
    pty: { clearBuffer: ptyClearBuffer }
  }
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function mountClear(ptyId: string) {
  const transport = { getPtyId: vi.fn(() => ptyId) }
  const binding = { dispose: vi.fn(), requestProgramRedraw: vi.fn() }
  const paneTransportsRef = { current: new Map([[PANE.id, transport]]) }
  const panePtyBindingsRef = { current: new Map([[PANE.id, binding]]) }
  const hook = renderHook(() =>
    usePaneScrollbackClear({
      initialLayoutRef: { current: undefined },
      clearedScrollbackLeafIdsRef: { current: new Set<string>() },
      paneTransportsRef,
      panePtyBindingsRef,
      persistLayoutSnapshot: vi.fn()
    } as unknown as Parameters<typeof usePaneScrollbackClear>[0])
  )
  return { hook, transport, binding, paneTransportsRef, panePtyBindingsRef }
}

async function settle(): Promise<void> {
  for (let index = 0; index < 5; index += 1) {
    await Promise.resolve()
  }
}

it('asks a remote pane program to redraw only after the host clear answers', async () => {
  const { hook, binding } = mountClear(REMOTE_PTY)
  act(() => hook.result.current.clearPaneScrollback(PANE))

  expect(runtimeCall).toHaveBeenCalledWith(
    expect.objectContaining({ selector: 'hetzner', method: 'terminal.clearBuffer' })
  )
  expect(ptyClearBuffer).not.toHaveBeenCalled()
  await settle()
  // Why: a redraw racing the host's headless clear would be wiped from its snapshot.
  expect(binding.requestProgramRedraw).not.toHaveBeenCalled()

  resolveHostClear({ ok: true, result: { cleared: true } })
  await settle()
  expect(binding.requestProgramRedraw).toHaveBeenCalledTimes(1)
  expect(binding.requestProgramRedraw).toHaveBeenCalledWith(
    SCROLLBACK_CLEAR_REDRAW_REASON,
    SCROLLBACK_CLEAR_REDRAW_OPTIONS
  )
})

it('still redraws a remote pane when the host clear fails, since the local screen is already blank', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const { hook, binding } = mountClear(REMOTE_PTY)
  act(() => hook.result.current.clearPaneScrollback(PANE))
  rejectHostClear(new Error('host unreachable'))
  await settle()
  expect(binding.requestProgramRedraw).toHaveBeenCalledTimes(1)
  warn.mockRestore()
})

it('skips the redraw when the pane moved to another PTY or binding before the host answered', async () => {
  const swapped = mountClear(REMOTE_PTY)
  act(() => swapped.hook.result.current.clearPaneScrollback(PANE))
  swapped.transport.getPtyId.mockReturnValue(toRemoteRuntimePtyId('term-2', 'hetzner'))
  resolveHostClear({ ok: true, result: { cleared: true } })
  await settle()
  expect(swapped.binding.requestProgramRedraw).not.toHaveBeenCalled()
  cleanup()

  const rebound = mountClear(REMOTE_PTY)
  act(() => rebound.hook.result.current.clearPaneScrollback(PANE))
  const replacement = { dispose: vi.fn(), requestProgramRedraw: vi.fn() }
  rebound.panePtyBindingsRef.current.set(PANE.id, replacement)
  resolveHostClear({ ok: true, result: { cleared: true } })
  await settle()
  expect(rebound.binding.requestProgramRedraw).not.toHaveBeenCalled()
  expect(replacement.requestProgramRedraw).not.toHaveBeenCalled()
})

it('leaves local panes to the daemon repaint and sends no client nudge', async () => {
  const { hook, binding } = mountClear(LOCAL_PTY)
  act(() => hook.result.current.clearPaneScrollback(PANE))
  await settle()
  expect(ptyClearBuffer).toHaveBeenCalledWith(LOCAL_PTY)
  expect(runtimeCall).not.toHaveBeenCalled()
  expect(binding.requestProgramRedraw).not.toHaveBeenCalled()
})

function mountRedrawSession() {
  const resize = vi.fn(() => true)
  const element = document.createElement('div')
  const screen = document.createElement('div')
  screen.className = 'xterm-screen'
  element.appendChild(screen)
  const parsedListeners = new Set<() => void>()
  const onWriteParsed = (listener: () => void) => {
    parsedListeners.add(listener)
    return { dispose: () => parsedListeners.delete(listener) }
  }
  const writeParsed = (): void => parsedListeners.forEach((listener) => listener())
  const session = {
    disposed: false,
    pane: { terminal: { cols: 120, rows: 40, element, onWriteParsed } },
    transport: { getPtyId: () => REMOTE_PTY, isConnected: () => true, resize },
    isRendererPtyResizeAuthoritative: () => true,
    shouldSuppressDesktopPtyResize: () => false
  } as unknown as ConnectPanePtySession
  bindRemoteProgramRedraw(session)
  return { session, resize, screen, writeParsed }
}

it('borrows one claimed row from the remote PTY and gives it back once the host confirms', () => {
  vi.useFakeTimers()
  const { session, resize } = mountRedrawSession()

  session.requestRemoteProgramRedraw('restore-unavailable')
  // Why claim: the host treats an unclaimed desktop size as passive and never resizes the PTY.
  expect(resize).toHaveBeenCalledTimes(1)
  expect(resize).toHaveBeenLastCalledWith(120, 39, { claim: true })

  setFitOverride(REMOTE_PTY, 'desktop-fit', 120, 39)
  vi.advanceTimersByTime(REMOTE_PROGRAM_REDRAW_RESTORE_MS - 1)
  expect(resize).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(1)
  expect(resize).toHaveBeenCalledTimes(2)
  expect(resize).toHaveBeenLastCalledWith(120, 40, { claim: true })
})

it('borrows a column instead for Cmd+K, so a full-height TUI keeps its input box on the same row', () => {
  vi.useFakeTimers()
  const { session, resize } = mountRedrawSession()

  session.requestRemoteProgramRedraw(SCROLLBACK_CLEAR_REDRAW_REASON, SCROLLBACK_CLEAR_REDRAW_OPTIONS)
  expect(resize).toHaveBeenCalledTimes(1)
  expect(resize).toHaveBeenLastCalledWith(119, 40, { claim: true })

  // Why: a desktop-fit answer for some other grid is not the host confirming the borrowed column.
  setFitOverride(REMOTE_PTY, 'desktop-fit', 120, 39)
  vi.advanceTimersByTime(REMOTE_PROGRAM_REDRAW_RESTORE_MS)
  expect(resize).toHaveBeenCalledTimes(1)

  setFitOverride(REMOTE_PTY, 'desktop-fit', 119, 40)
  vi.advanceTimersByTime(REMOTE_PROGRAM_REDRAW_RESTORE_MS)
  expect(resize).toHaveBeenCalledTimes(2)
  expect(resize).toHaveBeenLastCalledWith(120, 40, { claim: true })
})

it('keeps the Cmd+K narrower frame off screen until the full-width redraw has landed', () => {
  vi.useFakeTimers()
  const { session, screen, writeParsed } = mountRedrawSession()

  session.requestRemoteProgramRedraw(SCROLLBACK_CLEAR_REDRAW_REASON, SCROLLBACK_CLEAR_REDRAW_OPTIONS)
  expect(screen.style.opacity).toBe('0')
  setFitOverride(REMOTE_PTY, 'desktop-fit', 119, 40)
  // The program's narrower frame arrives while the column is borrowed: still hidden.
  writeParsed()
  vi.advanceTimersByTime(REMOTE_PROGRAM_REDRAW_RESTORE_MS)
  expect(screen.style.opacity).toBe('0')

  // Full-width redraw arrives in two chunks; reveal only once output goes quiet.
  writeParsed()
  vi.advanceTimersByTime(PROGRAM_REDRAW_VEIL_QUIET_MS - 1)
  writeParsed()
  vi.advanceTimersByTime(PROGRAM_REDRAW_VEIL_QUIET_MS - 1)
  expect(screen.style.opacity).toBe('0')
  vi.advanceTimersByTime(1)
  expect(screen.style.opacity).toBe('')
})

it('shows the screen again when the restore draws nothing or another viewer takes the size', () => {
  vi.useFakeTimers()
  const quiet = mountRedrawSession()
  quiet.session.requestRemoteProgramRedraw(
    SCROLLBACK_CLEAR_REDRAW_REASON,
    SCROLLBACK_CLEAR_REDRAW_OPTIONS
  )
  setFitOverride(REMOTE_PTY, 'desktop-fit', 119, 40)
  vi.advanceTimersByTime(REMOTE_PROGRAM_REDRAW_RESTORE_MS + PROGRAM_REDRAW_VEIL_RESTORE_MAX_MS - 1)
  expect(quiet.screen.style.opacity).toBe('0')
  vi.advanceTimersByTime(1)
  expect(quiet.screen.style.opacity).toBe('')

  const taken = mountRedrawSession()
  taken.session.requestRemoteProgramRedraw(
    SCROLLBACK_CLEAR_REDRAW_REASON,
    SCROLLBACK_CLEAR_REDRAW_OPTIONS
  )
  expect(taken.screen.style.opacity).toBe('0')
  setFitOverride(REMOTE_PTY, 'mobile-fit', 60, 30)
  expect(taken.screen.style.opacity).toBe('')
  setFitOverride(REMOTE_PTY, 'desktop-fit', 0, 0)
})

it('leaves the screen visible for redraws that do not ask for the veil', () => {
  const { session, screen } = mountRedrawSession()
  session.requestRemoteProgramRedraw('restore-unavailable')
  expect(screen.style.opacity).toBe('')
  session.flushRemoteProgramRedraw()
})
