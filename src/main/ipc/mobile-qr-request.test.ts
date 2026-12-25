import { expect, it } from 'vitest'
import { coordinateMobileQrRequests } from './mobile-qr-request'

it('shares the new address and code with both windows waiting on a rotation', async () => {
  const rotating = Promise.withResolvers<void>()
  let code = 1
  const getOffer = coordinateMobileQrRequests(async ({ address, rotate }) => {
    if (rotate) {
      await rotating.promise
      code++
    }
    return { available: true, endpoint: address ?? 'new.local', code }
  })
  const first = { sender: { id: 1 } }
  const second = { sender: { id: 2 } }
  const rotation = getOffer(first, { address: 'previous.local', rotate: true })
  const waiting = getOffer(second)
  const latest = getOffer(first)
  rotating.resolve()
  await rotation
  expect(await Promise.all([waiting, latest])).toEqual([
    { available: true, endpoint: 'new.local', code: 2 },
    { available: true, endpoint: 'new.local', code: 2 }
  ])
})
