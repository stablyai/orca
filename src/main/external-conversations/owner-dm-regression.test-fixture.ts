import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, afterEach, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { setSecretStore } from '#shared/secure-storage/secret-store'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { makeTestBot } from '../bots/core/bot.test-fixture'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
export const FOLDER_ID = 'folder-scout'
export const WORKTREE_ID = folderWorkspaceKey(FOLDER_ID)
export const LARK_APP_ID = 'cli_a1b2c3d4e5f68625'
export const OWNER_OPEN_ID = 'ou_repro_owner_1'
export const BOT_OPEN_ID = 'ou_repro_bot_1'

export const makeScoutBot = (members: Bot['members'] = []) =>
  makeTestBot({
    id: 'bot-repro-scout',
    name: 'ReproScout',
    folderWorkspaceId: FOLDER_ID,
    members
  })

export const MEMBER_OPEN_ID = 'ou_repro_member_1'

export function ownerDmRegressionContext() {
  let previousSecretStore: PropertyDescriptor | undefined
  const cleanups: (() => void | Promise<void>)[] = []

  beforeEach(() => {
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    const unused = (): never => {
      throw new Error('unused')
    }
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => null,
      encryptString: unused,
      decryptString: unused
    })
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    for (const cleanup of cleanups.splice(0).toReversed()) {
      await cleanup()
    }
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
  })

  function makeTempDir(prefix: string): string {
    const base = join(homedir(), '.cache', 'owner-dm-regressions', 'tmp-runs')
    mkdirSync(base, { recursive: true })
    const dir = mkdtempSync(join(base, prefix))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    return dir
  }

  return { cleanups, makeTempDir }
}
