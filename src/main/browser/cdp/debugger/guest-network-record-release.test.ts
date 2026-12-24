import { expect, it } from 'vitest'
import { GuestNetworkRecordRelease } from './guest-network-record-release'

function pollingPage(commands: [method: string, params: Record<string, unknown>][]) {
  const sent: unknown[] = []
  const records = new GuestNetworkRecordRelease(async (...command) => void sent.push(command))
  for (const [method, params] of commands) {
    records.noteCommand(method, params)
  }
  for (let request = 0; request < 50_000; request++) {
    records.noteEvent('Network.requestWillBeSent', {})
  }
  return sent
}

it('releases request records without dropping network state a client set', () => {
  const enable = { maxPostDataSize: 7 }
  const release = [
    ['Network.disable', {}, undefined],
    ['Network.enable', enable, undefined]
  ]
  expect(
    pollingPage([
      ['Network.enable', enable],
      ['Network.getCookies', {}]
    ])
  ).toEqual([...release, ...release])
  expect(
    pollingPage([
      ['Network.setExtraHTTPHeaders', { headers: { a: 'b' } }],
      ['Network.enable', enable]
    ])
  ).toEqual([])
})
