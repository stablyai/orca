// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TerminalQuickCommandLabelField } from './TerminalQuickCommandLabelField'

afterEach(cleanup)

it('names the label input by its visible label', () => {
  render(<TerminalQuickCommandLabelField label="Start dev" setDraft={() => undefined} />)
  expect(screen.getByLabelText<HTMLInputElement>('Label').value).toBe('Start dev')
})
