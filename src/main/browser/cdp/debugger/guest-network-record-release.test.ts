import { expect, it } from 'vitest'
import { GuestNetworkRecordRelease } from './guest-network-record-release'

type Command = [method: string, params: Record<string, unknown>, refused?: boolean]

async function pollingPage(commands: Command[]) {
  const sent: unknown[] = []
  const records = new GuestNetworkRecordRelease(async (...command) => void sent.push(command))
  for (const [method, params, refused] of commands) {
    records.noteCommand(
      method,
      params,
      refused ? Promise.reject(new Error('refused')) : Promise.resolve()
    )
  }
  await Promise.resolve()
  for (let request = 0; request < 50_000; request++) {
    records.noteEvent('Network.requestWillBeSent', {})
  }
  return sent
}

it('releases request records without dropping network state a client set', async () => {
  const enable = { maxPostDataSize: 7 }
  const release = [
    ['Network.disable', {}, undefined],
    ['Network.enable', enable, undefined]
  ]
  expect(
    await pollingPage([
      ['Network.enable', enable],
      ['Network.getCookies', {}],
      ['Network.enable', { maxPostDataSize: 'refused' }, true]
    ])
  ).toEqual([...release, ...release])
  expect(
    await pollingPage([
      ['Network.setExtraHTTPHeaders', { headers: { a: 'b' } }],
      ['Network.enable', enable]
    ])
  ).toEqual([])
})
