// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TerminalQuickCommandActionToggle } from './TerminalQuickCommandActionToggle'

afterEach(cleanup)

it('names the action toggle group for screen readers', () => {
  render(
    <TerminalQuickCommandActionToggle
      selectedAction="terminal-command"
      onActionChange={() => undefined}
    />
  )
  expect(screen.getByRole('radiogroup', { name: 'Action' })).toBeTruthy()
})
