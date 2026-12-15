// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CliReceipt } from '../../../../shared/updater/cli-receipts'
import { TooltipProvider } from '@/components/ui/tooltip'
import { NoticeSetting } from '../settings/agents/AgentsPane'
import { CliNotice, CliPill } from './CliReceipts'
import { followReceipts, useCliInbox } from './cli-inbox'

const failed: CliReceipt = {
  id: 'mac',
  aliases: [''],
  agent: 'claude',
  key: 'local',
  requestId: 'parent',
  outcome: 'failed',
  targetVersion: '2.1',
  failure: 'verification',
  pendingRetry: false,
  disabled: null
}
const success: CliReceipt = {
  ...failed,
  agent: 'codex',
  key: 'other',
  requestId: 'second',
  outcome: 'succeeded',
  previousVersion: '2.0'
}
const setMuted = vi.fn(async (_value: boolean) => {})
const retry = vi.fn(async () => {})
const animate = vi.fn(() => ({ finished: Promise.resolve(), cancel: vi.fn() }))
function show(rows: CliReceipt[], pill = true) {
  useCliInbox.setState({ rows, announcements: rows })
  return render(
    <TooltipProvider>
      <CliNotice />
      {pill && <CliPill />}
    </TooltipProvider>
  )
}
beforeEach(() => {
  vi.stubGlobal('api', { ...window.api, agentCliAutoUpdate: { receipts: { retry, setMuted } } })
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  Object.defineProperty(HTMLElement.prototype, 'animate', { value: animate, configurable: true })
})
afterEach(() => {
  cleanup()
  useCliInbox.setState(useCliInbox.getInitialState(), true)
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  vi.restoreAllMocks()
})
it('groups terminal outcomes and toggles a named inline explanation', () => {
  show([failed, success])
  expect(screen.getByText('CLI auto-updated')).toBeTruthy()
  expect(screen.getByText('1 updated · 1 failed')).toBeTruthy()
  expect(screen.getByText('2.0 → 2.1')).toBeTruthy()
  expect(screen.getByText('Claude Code').closest('.overflow-y-auto.max-h-56')).toBeTruthy()
  const toggle = screen.getByRole('button', { name: /Claude Code.*view error/ })
  fireEvent.click(toggle)
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  expect(screen.getByText('Could not verify the installed version').id).toBe(
    toggle.getAttribute('aria-controls')
  )
  fireEvent.click(toggle)
  expect(screen.queryByText('Could not verify the installed version')).toBeNull()
})
it('locks the retry action before IPC returns and sends one parent ID', async () => {
  const gate = Promise.withResolvers<void>()
  retry.mockReturnValueOnce(gate.promise)
  show([failed])
  expect(screen.getByText('CLI updates failed')).toBeTruthy()
  fireEvent.click(screen.getByText('Retry'))
  expect(screen.getByText('Retrying update')).toBeTruthy()
  const pending = screen.getByRole('button', { name: 'Retrying…' })
  expect(pending.hasAttribute('disabled')).toBe(true)
  fireEvent.click(pending)
  expect(retry).toHaveBeenCalledExactlyOnceWith('mac', 'parent')
  await act(async () => gate.resolve())
})
it('limits retry progress to the submitted product when another row shares the host lock', () => {
  show([
    { ...failed, disabled: 'pending', pendingRetry: true },
    { ...success, outcome: 'failed', disabled: 'pending' }
  ])
  expect(screen.getAllByText('Retrying…')).toHaveLength(1)
  expect(screen.getByRole('button', { name: 'Retry' }).hasAttribute('disabled')).toBe(true)
})
it('defers mute to dismissal and lets Settings restore notifications without motion', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  show([failed])
  fireEvent.click(screen.getByRole('checkbox'))
  expect(setMuted).not.toHaveBeenCalled()
  await act(async () => fireEvent.keyDown(screen.getByText('Done'), { key: 'Escape' }))
  expect(setMuted).toHaveBeenCalledWith(true)
  expect(animate).not.toHaveBeenCalled()
  act(() => useCliInbox.setState({ muted: true }))
  render(<NoticeSetting />)
  const toggle = screen.getByRole('switch', { name: /Auto-update notices/ })
  expect(toggle.getAttribute('aria-checked')).toBe('false')
  fireEvent.click(toggle)
  expect(setMuted).toHaveBeenLastCalledWith(false)
})
it.each([true, false])(
  'dismisses to a measured pill or fades in place (visible=%s)',
  async (visible) => {
    const view = show([success], visible)
    const pill = view.container.querySelector('[data-cli-pill]')
    if (pill) {
      vi.spyOn(pill, 'getBoundingClientRect').mockReturnValue(new DOMRect(50, 100, 30, 10))
    }
    fireEvent.click(screen.getByText('Done'))
    await waitFor(() => expect(useCliInbox.getState().announcements).toEqual([]))
    expect(animate).toHaveBeenCalledWith(
      [
        expect.anything(),
        { opacity: 0, transform: visible ? 'translate(65px,105px) scale(.1)' : 'none' }
      ],
      expect.objectContaining({ duration: 340 })
    )
    if (visible) {
      view.rerender(
        <TooltipProvider>
          <CliPill />
        </TooltipProvider>
      )
      fireEvent.click(screen.getByText('CLIs'))
      expect(
        (await screen.findByText('Codex CLI')).closest('.overflow-y-auto.max-h-56')
      ).toBeTruthy()
    }
  }
)
it('serializes invalidations and retains the open batch through a retry and mute', async () => {
  const read = vi
    .fn()
    .mockResolvedValueOnce({ rows: [failed], announcements: [failed], muted: false })
  const pending = {
    ...failed,
    outcome: 'pending',
    requestId: 'retry',
    retryOfRequestId: failed.requestId
  }
  read
    .mockResolvedValueOnce({ rows: [pending], announcements: [], muted: false })
    .mockResolvedValue({ rows: [success], announcements: [], muted: true })
  let refresh = () => {}
  const stop = vi.fn()
  vi.stubGlobal('api', {
    agentCliAutoUpdate: {
      receipts: {
        read,
        onUpdated: (fn: () => void) => {
          refresh = fn
          return stop
        }
      }
    }
  })
  const dispose = followReceipts()
  refresh()
  refresh()
  await waitFor(() => expect(useCliInbox.getState().announcements).toEqual([pending]))
  expect(read).toHaveBeenCalledTimes(2)
  refresh()
  await waitFor(() => expect(useCliInbox.getState().announcements).toEqual([]))
  expect(useCliInbox.getState().rows).toEqual([success])
  dispose?.()
  expect(stop).toHaveBeenCalledOnce()
})

it('reserves retry labels for retries and never displays interrupted results as successful', () => {
  const view = show([{ ...failed, outcome: 'pending' }])
  expect(screen.getByText('Updating')).toBeTruthy()
  expect(screen.getByText('Updating…')).toBeTruthy()
  act(() => useCliInbox.setState({ rows: [{ ...failed, outcome: 'interrupted' }] }))
  expect(view.container.querySelector('[data-cli-pill] .text-status-success')).toBeNull()
  expect(view.container.querySelector('[data-cli-pill] svg')).toBeTruthy()
})
it('leaves paired web clients out of receipt delivery', () => {
  vi.stubGlobal('__ORCA_WEB_CLIENT__', true)
  expect(followReceipts()).toBeUndefined()
})
