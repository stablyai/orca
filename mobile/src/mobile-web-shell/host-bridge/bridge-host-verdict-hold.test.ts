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

it('lets a view hide clear a drawn view while the verdict is closed, but queues it behind its own parked show', () => {
  const hold = createBridgeVerdictHold(
    () => null,
    () => {}
  )
  const view = (id: string, params: Record<string, unknown>) => ({
    v: 1 as const,
    type: 'request' as const,
    id: id.padEnd(22, '0'),
    method: 'native.browser.view',
    params
  })
  const frame = { x: 0, y: 0, width: 10, height: 10 }
  expect(hold.admit(view('a', { action: 'hide', id: 'drawn' }))).toBe(true)
  const show = { action: 'show', id: 'late', worktreeId: 'w', url: '', viewMode: 'mobile', frame }
  expect(hold.admit(view('b', show))).toBe(false)
  expect(hold.admit(view('c', { action: 'move', id: 'late', frame }))).toBe(false)
  expect(hold.admit(view('d', { action: 'hide', id: 'late' }))).toBe(false)
})
