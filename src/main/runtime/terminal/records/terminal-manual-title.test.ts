import { expect, it } from 'vitest'
import { resolveTerminalManualTitle } from './terminal-manual-title'

it('keeps an explicit terminal title when the saved tab has no custom title', () => {
  expect(resolveTerminalManualTitle(null, 'DEV-RUNNER')).toBe('DEV-RUNNER')
  expect(resolveTerminalManualTitle('   ', 'DEV-RUNNER')).toBe('DEV-RUNNER')
  expect(resolveTerminalManualTitle('Saved', 'DEV-RUNNER')).toBe('Saved')
  expect(resolveTerminalManualTitle(null, null)).toBeNull()
})
