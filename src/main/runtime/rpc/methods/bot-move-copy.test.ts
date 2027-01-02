import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { botsRootFolder } from '../../../bots/workspaces/bot-home'
import type { RpcContext } from '../core'
import { changedInMovingBot, packBot } from './bot-move-copy'

const mocks = vi.hoisted(() => ({
  records: vi.fn(async () => ({})),
  cleanUp: vi.fn(async () => ({}))
}))
vi.mock('../../../native-chat/agent-session-journal/forks/chat-move-file', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  removeUnusedTransfers: () => mocks.cleanUp()
}))
vi.mock('../../../bots/move/bot-move-records', () => ({
  movedRecordStores: () => ({ store: { listAutomations: () => [] } }),
  readMovingRecords: async () => mocks.records()
}))
vi.mock('./structured-sessions/creation/structured-agent-session-gate', () => ({
  requireInstalledStructuredHost: async () => ({
    deps: { journalDatabase: { stateDirectory: root } }
  })
}))

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-bot-copy-'))
  installFakeAppEnvironment({ getPath: () => root })
  mkdirSync(join(root, 'chat-moves'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function twoBots() {
  const ids = ['c1b0a7de-6f0e-4d0c-9a53-0d9f5f0f4a11', '0d5f1c52-0f6c-4b53-9d55-0a7be8a4cf02']
  const bots = ids.map((id, n) => ({ id, name: `Scout ${n}`, folder: `scout-${n}` }))
  const homes = bots.map(({ folder }) => join(botsRootFolder(), folder))
  for (const home of homes) {
    mkdirSync(home, { recursive: true })
    for (const name of ['SOUL.md', 'MEMORY.md', 'bot.json']) {
      writeFileSync(join(home, name), 'one')
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a copy reads only which bots there are
  const ctx = {
    runtime: {
      parts: {
        bots: {
          records: { list: () => bots },
          getConnectorCloud: () => ({ signedInAccount: () => 'ada' })
        }
      }
    }
  } as unknown as RpcContext
  const moves = ids.map((botId) => ({
    botId,
    moveId: botId,
    installationId: 'a3726ef1-0613-47a4-831c-ce0764261a9e',
    targetInstallationId: 'bc7a8696-8465-4f75-b359-2ae9906c08d1',
    account: 'ada'
  }))
  const pack = (move: (typeof moves)[number], copy = 1) =>
    packBot(ctx, root, { action: 'pack-bot', move, sessionIds: [], copy }, new Set())
  return { ctx, homes, moves, pack }
}

// Each would undo the other's copy and begin again for ever, and what was written last would go unnamed.
it('knows the last copy of each of two bots that move at once', async () => {
  const { ctx, homes, moves, pack } = twoBots()
  for (const move of moves) {
    await pack(move)
  }
  writeFileSync(join(homes[0]!, 'MEMORY.md'), 'two')
  const changed = await Promise.all(moves.map((move) => changedInMovingBot(ctx, move)))
  expect(changed).toEqual([
    { files: ['MEMORY.md'], records: [] },
    { files: [], records: [] }
  ])
})

// The driver went on without it: what changed since the newer copy would be looked for in the old one.
it.each(['records', 'cleanUp'] as const)(
  'forgets a copy that ends only after a newer one began, when it hangs at its %s',
  async (at) => {
    const { ctx, homes, moves, pack } = twoBots()
    const hung = Promise.withResolvers<void>()
    mocks[at].mockClear()
    mocks[at].mockImplementationOnce(async () => {
      await hung.promise
      return {}
    })
    const late = pack(moves[0]!)
    await vi.waitFor(() => expect(mocks[at]).toHaveBeenCalled())
    await pack(moves[0]!, 2)
    // The other computer doesn't have this, and only the comparison can say so.
    writeFileSync(join(homes[0]!, 'MEMORY.md'), 'two')
    hung.resolve()
    await expect(late).rejects.toThrow('changed')
    expect(await changedInMovingBot(ctx, moves[0]!)).toEqual({ files: ['MEMORY.md'], records: [] })
  }
)

it('compares a bot with no copy of an earlier try', async () => {
  const { ctx, moves, pack } = twoBots()
  await pack(moves[0]!)
  const next = { ...moves[0]!, moveId: moves[1]!.moveId }
  expect(await changedInMovingBot(ctx, next)).toBeNull()
  await pack(next, 2)
  // A late step of the earlier try takes nothing from this one.
  await expect(pack(moves[0]!, 3)).rejects.toThrow('changed')
  const other = { ...next, moveId: 'e0a1c0f4-4f0b-4c35-8a35-1c6f0a0f7b11', account: 'bob' }
  await expect(pack(other, 3)).rejects.toThrow('bot_move_other_account')
  expect(await changedInMovingBot(ctx, next)).toEqual({ files: [], records: [] })
  await pack(next, 3)
})
