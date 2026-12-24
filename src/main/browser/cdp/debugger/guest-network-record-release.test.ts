import { expect, it } from 'vitest'
import { GuestNetworkRecordRelease } from './guest-network-record-release'

type Command = [method: string, params: Record<string, unknown>, answer?: Promise<unknown>]

const enable = { maxPostDataSize: 7 }
const release = [
  ['Network.disable', {}, undefined],
  ['Network.enable', enable, undefined]
]

async function trackCommands(commands: Command[]) {
  const sent: unknown[] = []
  const records = new GuestNetworkRecordRelease(async (...command) => void sent.push(command))
  for (const [method, params, answer] of commands) {
    records.noteCommand(method, params, answer ?? Promise.resolve())
  }
  await Promise.resolve()
  const poll = (requests: number) => {
    for (let request = 0; request < requests; request++) {
      records.noteEvent('Network.requestWillBeSent', {})
    }
    return sent
  }
  return { records, poll }
}

it('releases request records every 20,000 requests with the settings Chromium accepted', async () => {
  const { records, poll } = await trackCommands([
    ['Network.enable', enable],
    ['Network.getCookies', {}],
    ['Network.enable', { maxPostDataSize: 'refused' }, Promise.reject(new Error('refused'))]
  ])
  expect(poll(50_000)).toEqual([...release, ...release])
  records.noteEvent('Page.frameNavigated', { frame: { id: 'child', parentId: 'main' } })
  expect(poll(10_000)).toEqual([...release, ...release, ...release])
  poll(19_999)
  records.noteEvent('Page.frameNavigated', { frame: { id: 'main' } })
  expect(poll(19_999)).toHaveLength(6)
})

it('never resets network state a client set or is still changing', async () => {
  const pinned = await trackCommands([
    ['Network.setExtraHTTPHeaders', { headers: { a: 'b' } }],
    ['Network.enable', enable]
  ])
  expect(pinned.poll(50_000)).toEqual([])
  const reordered = await trackCommands([
    ['Network.emulateNetworkConditions', { offline: true }],
    ['Network.disable', {}],
    ['Network.enable', enable]
  ])
  expect(reordered.poll(50_000)).toEqual([])
  const revoked = await trackCommands([
    ['Network.enable', enable],
    ['Network.setExtraHTTPHeaders', { headers: { a: 'b' } }, Promise.reject(new Error('revoked'))]
  ])
  expect(revoked.poll(50_000)).toEqual([])
  const changing = await trackCommands([
    ['Network.enable', enable],
    ['Network.setExtraHTTPHeaders', { headers: { a: 'b' } }, new Promise(() => {})]
  ])
  expect(changing.poll(50_000)).toEqual([])
})
