import { mkdtempSync, rmSync } from 'node:fs'
import type * as Os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import type { botHomeFolder } from '../../../bots/bot-home'
import { Store } from '../../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore
} from '../../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../orca-runtime'
import { deleteBotHandler } from './bots-delete-cleanup'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof Os>()),
  homedir: () => home.dir
}))
vi.mock('../../../bots/bot-home', async (importOriginal) => {
  const original = await importOriginal<{ botHomeFolder: typeof botHomeFolder }>()
  return {
    ...original,
    botsRootFolder: () => home.dir,
    botHomeFolder: (bot: Parameters<typeof botHomeFolder>[0]) =>
      original.botHomeFolder(bot, home.dir)
  }
})

beforeEach(() => {
  home.dir = mkdtempSync(join(tmpdir(), 'orca-bot-delete-'))
  installFakeAppEnvironment({ getPath: () => home.dir })
})
afterEach(async () => {
  await closeTestStores()
  rmSync(home.dir, { recursive: true, force: true })
})

it.each(['Telegram', 'Lark'] as const)(
  'reports a %s credential that a bot delete couldn’t remove',
  async (app) => {
    const store = createSqliteTestStore(Store, { dataFile: join(home.dir, 'orca-data.json') })
    const bot = makeTestBot()
    store.saveBot(bot)
    const runtime = new OrcaRuntimeService(store)
    const failing = {
      forgetBot: async () => {
        throw new Error('keychain locked')
      }
    }
    Object.assign(runtime, app === 'Telegram' ? { telegramHost: failing } : { larkHost: failing })

    await expect(deleteBotHandler({ botId: bot.id }, runtime)).rejects.toThrow(
      `its saved ${app} credential couldn’t be removed: keychain locked`
    )
    expect(store.getBots()).toEqual([])
  }
)
