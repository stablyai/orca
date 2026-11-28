import { expect, it } from 'vitest'
import { createTerminalRevealWarning } from './terminal-presentation'

it('points a hidden new terminal at terminal switch as a request, not a focus', () => {
  expect(createTerminalRevealWarning('term_scan')).toBe(
    'Terminal term_scan is running, but no Orca window was available to focus it. Run `orca terminal switch --terminal term_scan` to ask an Orca window to show it.'
  )
})
