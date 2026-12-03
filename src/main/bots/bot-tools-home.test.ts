import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, expectTypeOf, it } from 'vitest'
import {
  hasBotToolsCli,
  type BotToolsCli,
  type BotToolsFolder,
  type BotToolsHome
} from './bot-tools-home'
import {
  hasBotToolsCli as hasBotToolsCliFromHost,
  type BotToolsCli as BotToolsCliFromHost,
  type BotToolsFolder as BotToolsFolderFromHost,
  type BotToolsHome as BotToolsHomeFromHost
} from './bot-tools-host'

const dirs: string[] = []
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('bot-tools-home', () => {
  it('keeps moved bindings identical to bot-tools-host re-exports', () => {
    expect(hasBotToolsCliFromHost).toBe(hasBotToolsCli)
    expectTypeOf<BotToolsFolderFromHost>().toEqualTypeOf<BotToolsFolder>()
    expectTypeOf<BotToolsCliFromHost>().toEqualTypeOf<BotToolsCli>()
    expectTypeOf<BotToolsHomeFromHost>().toEqualTypeOf<BotToolsHome>()
    expectTypeOf(hasBotToolsCliFromHost).toEqualTypeOf(hasBotToolsCli)
  })

  it('distinguishes CLI homes from folder-only homes on a seeded folder', () => {
    const folder = tempDir('bot-tools-home-')
    const signInFolder = tempDir('bot-tools-sign-in-')
    const base: BotToolsFolder = {
      botId: 'bot',
      folder,
      signInFolder,
      otherBotFolders: []
    }
    const claudeHome: BotToolsHome = {
      ...base,
      agent: 'claude',
      command: 'claude',
      prefixArgs: [],
      env: {},
      accountHome: null
    }
    const codexHome: BotToolsHome = {
      ...base,
      agent: 'codex',
      command: 'codex',
      prefixArgs: [],
      env: {},
      accountHome: null
    }
    const nonCliHome: BotToolsHome = {
      ...base,
      agent: 'antigravity'
    }

    expect(hasBotToolsCli(claudeHome)).toBe(true)
    expect(hasBotToolsCli(codexHome)).toBe(true)
    expect(hasBotToolsCli(nonCliHome)).toBe(false)
  })
})
