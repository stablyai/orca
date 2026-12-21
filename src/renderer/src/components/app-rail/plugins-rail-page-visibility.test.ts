import { expect, it } from 'vitest'
import { sanitizeHydratedActiveView } from '@/store/slices/ui/ui-slice-hydration-sanitizers'

it('never restores a paired web client onto the desktop-only Plugins page', () => {
  expect(sanitizeHydratedActiveView('plugins', true)).toBe('terminal')
  expect(sanitizeHydratedActiveView('plugins', false)).toBe('plugins')
})
