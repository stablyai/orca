import { copyFileSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTreeSync } from '../../shared/file-write/windows-transient-lock-removal'
import { _resetSecretStoreForTests } from '../../shared/secure-storage/secret-store'
import { botEnvPath, botLaunchEnv, readBotEnv, saveBotEnv, useBotEnvRoot } from './bot-env-store'
import { installFakeSealingStore } from './tool-relay/bot-tool-relay.test-fixtures'

const SECRET = 'ghp_OWNER_SECRET'
let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'bot-env-'))
  useBotEnvRoot(root)
  installFakeSealingStore()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  useBotEnvRoot(null)
  _resetSecretStoreForTests()
  vi.restoreAllMocks()
  removeTreeSync(root)
})

describe('bot env store', () => {
  it('seals values and opens them only for the bot they were saved for', async () => {
    const deploy = join(root, 'bots', 'deploy')
    const other = join(root, 'bots', 'other')
    await saveBotEnv(deploy, [{ key: 'GITHUB_TOKEN', value: SECRET }])

    expect(readFileSync(botEnvPath(deploy), 'utf8')).not.toContain(SECRET)
    expect(await botLaunchEnv(deploy)).toEqual({ GITHUB_TOKEN: SECRET })

    mkdirSync(dirname(botEnvPath(other)), { recursive: true })
    copyFileSync(botEnvPath(deploy), botEnvPath(other))
    await expect(readBotEnv(other)).rejects.toThrow()
    expect(await botLaunchEnv(other)).toEqual({})
  })

  it('keeps a saved value only when asked and refuses to keep one that was never saved', async () => {
    const folder = join(root, 'bots', 'deploy')
    await saveBotEnv(folder, [
      { key: 'GITHUB_TOKEN', value: SECRET },
      { key: 'AWS_PROFILE', value: 'prod' }
    ])
    await saveBotEnv(folder, [{ key: 'GITHUB_TOKEN', keep: true }])

    expect(await readBotEnv(folder)).toEqual({ GITHUB_TOKEN: SECRET })
    await expect(saveBotEnv(folder, [{ key: 'KUBECONFIG', keep: true }])).rejects.toThrow()
  })
})
