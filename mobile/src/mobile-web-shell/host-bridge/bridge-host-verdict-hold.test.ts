import { expect, it } from 'vitest'
import { createBridgeVerdictHold } from './bridge-host-verdict-hold'

it('holds every native verb the host serves until the verdict opens, and lets phone-only ones pass', () => {
  const hold = createBridgeVerdictHold(
    () => null,
    () => {}
  )
  const request = (method: string, id: string) => ({
    v: 1 as const,
    type: 'request' as const,
    id: id.padEnd(22, '0'),
    method
  })
  expect(hold.admit(request('native.browser.view', 'a'))).toBe(false)
  expect(hold.admit(request('native.browser.local', 'b'))).toBe(false)
  expect(hold.admit(request('native.pdf.view', 'c'))).toBe(false)
  expect(hold.admit(request('native.clipboard.read', 'd'))).toBe(true)
})
