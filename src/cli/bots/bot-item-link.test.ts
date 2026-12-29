import { afterEach, expect, it, vi } from 'vitest'
import { makeTestBotItem } from '#shared/bots/items/bot-item.test-fixture'
import { BOT_ITEM_HANDLERS } from './bot-items'

const HOST = 'q7Yk3o0c1mJwq2bqS8m1cVxQd0R4nF5tH6uI7oP8aZk'
const UID = '29b3f43a-38a7-41d3-95ac-adac5e7bb227'
const item = makeTestBotItem(219, { uid: UID, owner: { botId: 'owner-bot', name: 'Owner bot' } })

afterEach(() => vi.restoreAllMocks())

async function show(
  environmentSelector: string | null,
  fingerprint?: string,
  shown: object = item
): Promise<string> {
  const lines: string[] = []
  vi.spyOn(console, 'log').mockImplementation((line: string) => void lines.push(line))
  const call = async (method: string) => {
    if (method === 'status.get' && fingerprint === undefined) {
      throw new Error('unreachable')
    }
    return {
      ok: true,
      result:
        method === 'status.get' ? { peerFingerprint: fingerprint } : { item: shown, events: [] }
    }
  }
  const context = {
    flags: new Map([['id', '219']]),
    client: { call, isRemote: environmentSelector !== null, environmentSelector },
    json: false,
    cwd: '/'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these fields.
  await BOT_ITEM_HANDLERS['bot item show']!(context as never)
  return lines.join('\n')
}

// A number alone opens whatever item has it on the reader's own computer.
it("never offers another computer's item by its number alone", async () => {
  expect(await show(null)).toContain('](item:219)')
  expect(await show('office', HOST)).toContain(
    `](orca://bot/owner-bot?botItem=219&itemUid=${UID}&host=${HOST})`
  )
  for (const unlinked of [
    await show('office'),
    await show('office', 'short'),
    await show('relayed-wsl:server:host', HOST),
    await show('office', HOST, { ...item, uid: undefined })
  ]) {
    expect(unlinked).toContain('Name it in words')
    expect(unlinked).toContain('Owner bot on ')
    expect(unlinked).not.toMatch(/item:219|orca:\/\//)
  }
})
