import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { makeTestBotItem } from '#shared/bots/items/bot-item.test-fixture'
import { getRuntimeMetadataPath } from '#shared/remote-runtime/bootstrap/runtime-bootstrap'
import { BOT_ITEM_HANDLERS } from './bot-items'

let userDataPath: string
beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-item-link-'))
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(userDataPath, { recursive: true, force: true })
})

function setLocalId(runtimeId: string): void {
  writeFileSync(getRuntimeMetadataPath(userDataPath), JSON.stringify({ runtimeId }))
}

async function show(isRemote: boolean, answeredBy?: string): Promise<string> {
  const lines: string[] = []
  vi.spyOn(console, 'log').mockImplementation((line: string) => void lines.push(line))
  const reply = {
    ok: true,
    result: { item: makeTestBotItem(219), events: [] },
    _meta: { runtimeId: answeredBy }
  }
  const context = {
    flags: new Map([['id', '219']]),
    client: { call: async () => reply, isRemote, userDataPath },
    json: false,
    cwd: '/'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these fields.
  await BOT_ITEM_HANDLERS['bot item show']!(context as never)
  return lines.join('\n')
}

// Clicking `item:219` for another computer's item opens, and acts on, this computer's own item 219.
it("links an item by number only when this computer's Orca holds it", async () => {
  expect(await show(false, 'this-orca')).toContain('](item:219)')
  expect(await show(true, 'this-orca'), 'no local Orca to compare with').not.toContain('item:219')
  expect(await show(true), 'no id on either side').not.toContain('item:219')
  setLocalId('')
  expect(await show(true, ''), 'two empty ids').not.toContain('item:219')
  setLocalId('this-orca')
  expect(await show(true, 'other-orca')).not.toContain('item:219')
  expect(await show(true, 'this-orca'), 'paired with itself').toContain('](item:219)')
})
