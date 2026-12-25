// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EVENT_ONLY_SCHEDULE } from '../../../../../shared/automation-event-triggers'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { ItemAutomationChip } from './ItemAutomationChip'

const WATCH_WAIT = {
  id: 'watch-pr-41230',
  name: 'PR acme/app#41230',
  enabled: true,
  nextRunAt: null,
  updatedAt: 1_700_000_000_000,
  ...EVENT_ONLY_SCHEDULE,
  workspaceId: 'ws',
  on: [
    { source: 'github' as const, event: 'ci_finished' as const, subject: 'acme/app#41230' },
    { source: 'github' as const, event: 'review' as const, subject: 'acme/app#41230' }
  ],
  once: { by: 1_700_010_000_000 }
}

vi.mock('../use-bot-activity', () => ({
  useBotActivity: () => ({
    workers: [],
    inProgress: [],
    completed: [],
    automations: [{ key: WATCH_WAIT.id, automation: WATCH_WAIT, failing: false }],
    waits: [{ key: WATCH_WAIT.id, automation: WATCH_WAIT, failing: false }]
  })
}))

afterEach(cleanup)

const WATCH_ROW = {
  kind: 'automation' as const,
  key: `automation:${WATCH_WAIT.id}`,
  ref: WATCH_WAIT.id,
  name: WATCH_WAIT.name,
  on: WATCH_WAIT.on,
  active: true
}

describe('ItemAutomationChip popover trigger and focus return', () => {
  it('restores keyboard focus to the chip on Escape and toggles cleanly on a second click', async () => {
    render(<ItemAutomationChip bot={fixtureCos} row={WATCH_ROW} />)

    const chip = screen.getByRole('button', { name: 'Watching PR #41230' })
    expect(chip.getAttribute('aria-haspopup')).toBe('dialog')
    expect(chip.getAttribute('aria-expanded')).toBe('false')

    act(() => {
      chip.focus()
      fireEvent.click(chip)
    })

    expect(chip.getAttribute('aria-expanded')).toBe('true')
    expect(chip.getAttribute('aria-controls')).toBeTruthy()
    expect(screen.getByRole('dialog', { name: 'Watching PR #41230' })).toBeTruthy()
    const cancel = screen.getByRole('button', { name: 'Cancel waiting for Watching PR #41230' })
    expect(cancel.tabIndex).toBeGreaterThanOrEqual(0)

    act(() => {
      cancel.focus()
    })
    expect(document.activeElement).toBe(cancel)

    act(() => {
      fireEvent.keyDown(cancel, { key: 'Escape', bubbles: true, cancelable: true })
    })

    expect(chip.getAttribute('aria-expanded')).toBe('false')
    expect(
      screen.queryByRole('button', { name: 'Cancel waiting for Watching PR #41230' })
    ).toBeNull()
    // Radix's focus scope returns focus to the trigger in a timeout after the content unmounts.
    await waitFor(() => expect(document.activeElement).toBe(chip))

    // Reopen and click the chip again (pointerdown + click): must toggle closed, not race back open.
    act(() => {
      fireEvent.pointerDown(chip, { pointerType: 'mouse' })
      fireEvent.click(chip)
    })
    expect(chip.getAttribute('aria-expanded')).toBe('true')

    act(() => {
      fireEvent.pointerDown(chip, { pointerType: 'mouse' })
      fireEvent.click(chip)
    })
    expect(chip.getAttribute('aria-expanded')).toBe('false')
    expect(
      screen.queryByRole('button', { name: 'Cancel waiting for Watching PR #41230' })
    ).toBeNull()
  })
})
