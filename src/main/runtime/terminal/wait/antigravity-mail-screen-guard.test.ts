import { expect, it } from 'vitest'
import { evaluateAntigravityDeliveryScreenHold } from './antigravity-mail-screen-guard'

it('holds mail only while a wrapped picker footer is at the bottom of the terminal', () => {
  const hold = (lines: string[]) =>
    evaluateAntigravityDeliveryScreenHold({
      screen: { lines },
      providerSnapshotPreferred: false,
      hydrationPending: false
    })
  const menu = ['Keyboard: ↑/↓ Naviga', 'te  ←/→ Effort  ente', 'r Select  esc Go Bac', 'k']
  expect(hold([...menu, '   '])).toBe('overlay')
  expect(hold([...menu, '─────────', '>', '─────────', '? for shortcuts'])).toBeNull()
})
