import { expect, it } from 'vitest'
import { CodexHistoryPassRequests } from './codex-history-pass-queue'

it('carries a waiting launch obligation through shared and private background replacements', async () => {
  const requests = new CodexHistoryPassRequests()
  let release: () => void = () => {}
  const blocked = requests.enqueue(
    'host',
    () =>
      new Promise<void>((resolve) => {
        release = resolve
      })
  )
  const launch = requests.request(
    { queue: 'host', home: 'account', shared: false, forLaunch: true },
    async () => {
      throw new Error('Superseded launch must not run')
    }
  )
  const shared = requests.request(
    { queue: 'host', home: 'account', shared: true, forLaunch: false },
    async () => {
      throw new Error('Superseded sharing must not run')
    }
  )
  const privatePass = requests.request(
    { queue: 'host', home: 'account', shared: false, forLaunch: false },
    async (forLaunch) => {
      expect(forLaunch).toBe(true)
      throw new Error('Private history detachment incomplete')
    }
  )
  const outcomes = Promise.all(
    [launch, shared, privatePass].map((pass) =>
      expect(pass).rejects.toThrow('Private history detachment incomplete')
    )
  )
  release()
  await blocked
  await outcomes
})

it('retains a replacement launch failure after its owner is cleaned up before background work', async () => {
  const requests = new CodexHistoryPassRequests()
  let release: () => void = () => {}
  const blocked = requests.enqueue(
    'host',
    () =>
      new Promise<void>((resolve) => {
        release = resolve
      })
  )
  const background = requests.request(
    { queue: 'host', home: 'account', shared: false, forLaunch: false },
    async () => {
      throw new Error('Superseded background must not run')
    }
  )
  const launch = requests.request(
    { queue: 'host', home: 'account', shared: false, forLaunch: true },
    async () => {
      throw new Error('Private history detachment incomplete')
    }
  )
  const outcomes = Promise.all(
    [background, launch].map((pass) =>
      expect(pass).rejects.toThrow('Private history detachment incomplete')
    )
  )
  release()
  await blocked
  await outcomes
})
