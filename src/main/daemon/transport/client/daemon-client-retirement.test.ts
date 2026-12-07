import { expect, it } from 'vitest'
import { DaemonClient } from './daemon-client'

it('retires every grant synchronously on deliberate disconnect despite listener removal or errors', () => {
  const client = new DaemonClient({ socketPath: '/unused', tokenPath: '/unused-token' })
  const retired: string[] = []
  let removeSecond = (): void => {}
  client.onConnectionRetired(() => {
    retired.push('first')
    removeSecond()
    throw new Error('observer')
  })
  removeSecond = client.onConnectionRetired(() => {
    retired.push('second')
  })
  client.disconnect()
  expect(retired).toEqual(['first', 'second'])
  client.disconnect()
  expect(retired).toEqual(['first', 'second'])
})
