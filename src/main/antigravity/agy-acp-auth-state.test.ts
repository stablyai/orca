import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { AntigravityChatAuthConfig } from '../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { clearStaleAgyOverrideAuthState } from './agy-acp-auth-state'

const homes: string[] = []
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })))
})

async function agyHome(state: string, extraEnv: Record<string, string> = {}) {
  const home = await mkdtemp(join(tmpdir(), 'agy-acp-auth-state-'))
  homes.push(home)
  const statePath = join(home, '.gemini', 'antigravity-cli', 'cache', 'acp-auth-state.json')
  await mkdir(dirname(statePath), { recursive: true })
  await writeFile(statePath, state)
  // ProgramData keeps the Windows admin settings lookup inside the temp home; neutral gateway/ADC
  // selectors prevent host environment variables from leaking into the oauth-personal cases.
  const env = {
    HOME: home,
    USERPROFILE: home,
    ProgramData: home,
    AGY_LLM_GATEWAY_URL: '',
    AGY_ADC_AUTH: '',
    ...extraEnv
  }
  return { home, statePath, env }
}

const BUSINESS: AntigravityChatAuthConfig = {
  method: 'oauth-business',
  gcpProject: 'proj',
  gcpLocation: 'global'
}

const exists = (path: string) =>
  lstat(path).then(
    () => true,
    () => false
  )

it.each([
  ['oauth-personal', 'gemini-api-key', { method: 'oauth-personal' }],
  ['oauth-personal', 'agent-platform', { method: 'oauth-personal' }],
  ['oauth-business', 'gemini-api-key', BUSINESS],
  ['oauth-business', 'agent-platform', BUSINESS],
  ['no saved method', 'gemini-api-key', undefined]
] as const)('under %s clears a persisted %s method', async (_label, methodId, config) => {
  const { statePath, env } = await agyHome(`\uFEFF{"methodId":"${methodId}"}`, {
    GEMINI_API_KEY: 'env-key'
  })
  await clearStaleAgyOverrideAuthState(env, config)
  expect(await exists(statePath)).toBe(false)
})

it.each([
  ['a settings.json modelProvider', 'settings', '{"modelProvider":"openai"}', {}],
  ['a settings.json key auth type', 'settings', '{"auth":{"type":"gemini-api-key"}}', {}],
  ['a config.json gateway', 'config', '{"gateway":{"url":"https://gateway.invalid"}}', {}],
  ['AGY_LLM_GATEWAY_URL', null, '', { AGY_LLM_GATEWAY_URL: 'https://gateway.invalid' }],
  ['AGY_ADC_AUTH', null, '', { AGY_ADC_AUTH: '1' }]
] as const)(
  'under oauth-personal keeps the persisted method when %s may serve the chat',
  async (_label, file, content, extraEnv) => {
    const { home, statePath, env } = await agyHome('{"methodId":"gemini-api-key"}', extraEnv)
    if (file) {
      const path =
        file === 'settings'
          ? join(home, '.gemini', 'antigravity-cli', 'settings.json')
          : join(home, '.gemini', 'config', 'config.json')
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, content)
    }
    await clearStaleAgyOverrideAuthState(env, { method: 'oauth-personal' })
    expect(await readFile(statePath, 'utf8')).toBe('{"methodId":"gemini-api-key"}')
  }
)

it.each(['{"methodId":"oauth-personal"}', '{"methodId":"something-new"}', '{"methodId":', '[]'])(
  'keeps acp-auth-state.json holding %s',
  async (state) => {
    const { statePath, env } = await agyHome(state)
    await clearStaleAgyOverrideAuthState(env, { method: 'oauth-personal' })
    expect(await readFile(statePath, 'utf8')).toBe(state)
  }
)

it.skipIf(process.platform === 'win32')('leaves a linked acp-auth-state.json alone', async () => {
  const { home, statePath, env } = await agyHome('')
  const target = join(home, 'elsewhere.json')
  await writeFile(target, '{"methodId":"gemini-api-key"}')
  await rm(statePath)
  await symlink(target, statePath)
  await clearStaleAgyOverrideAuthState(env, BUSINESS)
  expect((await lstat(statePath)).isSymbolicLink()).toBe(true)
  expect(await readFile(target, 'utf8')).toBe('{"methodId":"gemini-api-key"}')
})
