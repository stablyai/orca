import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { botsRootFolder } from '../../../bots/workspaces/bot-home'
import type { RpcContext } from '../core'
import { changedInMovingBot, packBot } from './bot-move-copy'

vi.mock('../../../bots/move/bot-move-records', () => ({
  movedRecordStores: () => ({ store: { listAutomations: () => [] } }),
  readMovingRecords: async () => ({})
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

// Each would undo the other's copy and begin again for ever, and what was written last would go unnamed.
it('knows the last copy of each of two bots that move at once', async () => {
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
    runtime: { parts: { bots: { records: { list: () => bots } } } }
  } as unknown as RpcContext
  const moves = ids.map((botId) => ({
    botId,
    moveId: botId,
    installationId: 'a3726ef1-0613-47a4-831c-ce0764261a9e',
    targetInstallationId: 'bc7a8696-8465-4f75-b359-2ae9906c08d1',
    account: 'ada'
  }))
  for (const move of moves) {
    const step = { action: 'pack-bot' as const, move, sessionIds: [], copy: 1 }
    await packBot(ctx, root, step, new Set())
  }
  writeFileSync(join(homes[0]!, 'MEMORY.md'), 'two')
  const changed = await Promise.all(moves.map((move) => changedInMovingBot(ctx, move)))
  expect(changed).toEqual([
    { files: ['MEMORY.md'], records: [] },
    { files: [], records: [] }
  ])
})
