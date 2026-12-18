import { expect, it } from 'vitest'
import { formatContextMenuTitle } from './browser-extension-context-menu-target'

it('strips mnemonics from the title only and inserts the selection verbatim', () => {
  expect(formatContextMenuTitle("&Search for '%s'", 'AT&T $$ $&')).toBe("Search for 'AT&T $$ $&'")
  expect(formatContextMenuTitle('Save && share %s', 'R&D')).toBe('Save & share R&D')
  expect(formatContextMenuTitle('Show %&s', 'R&D')).toBe('Show %s')
})
