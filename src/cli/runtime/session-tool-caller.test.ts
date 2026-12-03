import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { adoptSessionToolCaller } from './session-tool-caller'

// A shared tool process keeps the identity of whichever chat started it.
const inherited = () => ({
  ORCA_AGENT_SESSION_TOOL_TOKEN: 'token-b',
  ORCA_AGENT_SESSION_ID: 'chat-a',
  ORCA_TERMINAL_HANDLE: 'term_a',
  ORCA_BOT_TOOLS_TOKEN: 'bot-a-secret'
})

describe('adoptSessionToolCaller', () => {
  it("takes the host's identity for the token, never the inherited one", async () => {
    const env: NodeJS.ProcessEnv = inherited()
    await adoptSessionToolCaller(env, async (token) =>
      token === 'token-b' ? { env: { ORCA_AGENT_SESSION_ID: 'chat-b' } } : { env: null }
    )
    expect(env).toEqual({
      ORCA_AGENT_SESSION_TOOL_TOKEN: 'token-b',
      ORCA_AGENT_SESSION_ID: 'chat-b'
    })
  })

  it('runs nothing when the host names no one or cannot answer', async () => {
    for (const answer of [
      async () => ({ env: null }),
      async () => {
        throw new Error('runtime_unavailable')
      }
    ]) {
      const env: NodeJS.ProcessEnv = inherited()
      await expect(adoptSessionToolCaller(env, answer)).rejects.toThrow(/ran nothing/)
      expect(env).toEqual({ ORCA_AGENT_SESSION_TOOL_TOKEN: 'token-b' })
    }
  })

  it("refuses a bot's tool whose token never arrived, and only a bot's", async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-tool-caller-'))
    try {
      await mkdir(join(home, 'orca-sessions'))
      await writeFile(
        join(home, 'orca-sessions', 'local-bot.json'),
        JSON.stringify({ orcaBot: '1' })
      )
      await writeFile(join(home, 'orca-sessions', 'local-chat.json'), JSON.stringify({}))
      const noTrade = async () => {
        throw new Error('no token to trade')
      }
      await expect(
        adoptSessionToolCaller({ HERMES_HOME: home, HERMES_SESSION_ID: 'local-bot' }, noTrade)
      ).rejects.toThrow(/ran nothing/)
      // A delegated subagent's tool runs under its own session id, beside its chat's.
      await expect(
        adoptSessionToolCaller(
          { HERMES_HOME: home, HERMES_SESSION_ID: 'child', HERMES_SESSION_CHAT_ID: 'local-bot' },
          noTrade
        )
      ).rejects.toThrow(/ran nothing/)
      await expect(
        adoptSessionToolCaller({ HERMES_HOME: home, HERMES_SESSION_ID: 'local-chat' }, noTrade)
      ).resolves.toBeUndefined()
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it('applies CLI routing env from the matching session file before trading the token', async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-tool-caller-'))
    try {
      await mkdir(join(home, 'orca-sessions'))
      await writeFile(
        join(home, 'orca-sessions', 'local-b.json'),
        JSON.stringify({
          ORCA_AGENT_SESSION_TOOL_TOKEN: 'token-b',
          ORCA_USER_DATA_PATH: '/orca-b',
          ORCA_STRUCTURED_SESSION: '1',
          ORCA_ENVIRONMENT: '',
          ORCA_PAIRING_CODE: null,
          ORCA_RUNTIME_SOURCE_ID: 'src-b',
          ORCA_RUNTIME_SOURCE_INCARNATION: 'inc-b',
          ORCA_RUNTIME_SOURCE_PROFILE_PATH: '/orca-b',
          UNRELATED_KEY: 'ignored'
        })
      )
      const env: NodeJS.ProcessEnv = {
        ...inherited(),
        HERMES_HOME: home,
        HERMES_SESSION_ID: 'local-b',
        ORCA_USER_DATA_PATH: '/stale-gateway',
        ORCA_ENVIRONMENT: 'stale-remote',
        ORCA_PAIRING_CODE: 'stale-pair',
        ORCA_RUNTIME_SOURCE_ID: 'stale-src'
      }
      let seenDuringTrade: Record<string, string | undefined> | undefined
      await adoptSessionToolCaller(env, async (token) => {
        seenDuringTrade = {
          ORCA_USER_DATA_PATH: env.ORCA_USER_DATA_PATH,
          ORCA_ENVIRONMENT: env.ORCA_ENVIRONMENT,
          ORCA_PAIRING_CODE: env.ORCA_PAIRING_CODE,
          ORCA_RUNTIME_SOURCE_ID: env.ORCA_RUNTIME_SOURCE_ID,
          ORCA_AGENT_SESSION_ID: env.ORCA_AGENT_SESSION_ID
        }
        return token === 'token-b' ? { env: { ORCA_AGENT_SESSION_ID: 'chat-b' } } : { env: null }
      })
      expect(seenDuringTrade).toEqual({
        ORCA_USER_DATA_PATH: '/orca-b',
        ORCA_ENVIRONMENT: '',
        ORCA_PAIRING_CODE: undefined,
        ORCA_RUNTIME_SOURCE_ID: 'src-b',
        ORCA_AGENT_SESSION_ID: undefined
      })
      expect(env).toMatchObject({
        ORCA_AGENT_SESSION_TOOL_TOKEN: 'token-b',
        ORCA_AGENT_SESSION_ID: 'chat-b',
        ORCA_USER_DATA_PATH: '/orca-b',
        ORCA_STRUCTURED_SESSION: '1',
        ORCA_ENVIRONMENT: '',
        ORCA_RUNTIME_SOURCE_ID: 'src-b',
        ORCA_RUNTIME_SOURCE_INCARNATION: 'inc-b',
        ORCA_RUNTIME_SOURCE_PROFILE_PATH: '/orca-b'
      })
      expect(env.ORCA_PAIRING_CODE).toBeUndefined()
      expect(env.UNRELATED_KEY).toBeUndefined()
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it('reads Antigravity session tokens from file only under ORCA_STRUCTURED_SESSION=1 and fails closed for closed bots', async () => {
    const appDataDir = await mkdtemp(join(tmpdir(), 'orca-agy-caller-'))
    try {
      await mkdir(join(appDataDir, 'orca-sessions'))
      await writeFile(
        join(appDataDir, 'orca-sessions', 'conv-1.json'),
        JSON.stringify({
          ORCA_AGENT_SESSION_TOOL_TOKEN: 'agy-token-1',
          ORCA_USER_DATA_PATH: '/orca-agy',
          ORCA_STRUCTURED_SESSION: '1'
        })
      )
      await writeFile(
        join(appDataDir, 'orca-sessions', 'conv-bot-closed.json'),
        JSON.stringify({ orcaBot: '1' })
      )

      // Inside a shared structured session: reads token from file and trades it.
      const structuredEnv: NodeJS.ProcessEnv = {
        ORCA_STRUCTURED_SESSION: '1',
        ANTIGRAVITY_APP_DATA_DIR: appDataDir,
        ANTIGRAVITY_CONVERSATION_ID: 'conv-1',
        ORCA_AGENT_SESSION_ID: 'stale-other-chat'
      }
      await adoptSessionToolCaller(structuredEnv, async (token) =>
        token === 'agy-token-1' ? { env: { ORCA_AGENT_SESSION_ID: 'agy-chat-1' } } : { env: null }
      )
      expect(structuredEnv.ORCA_AGENT_SESSION_ID).toBe('agy-chat-1')
      expect(structuredEnv.ORCA_USER_DATA_PATH).toBe('/orca-agy')

      // Standalone terminal outside Orca (no ORCA_STRUCTURED_SESSION=1): ignores stale non-bot file.
      const standaloneEnv: NodeJS.ProcessEnv = {
        ANTIGRAVITY_APP_DATA_DIR: appDataDir,
        ANTIGRAVITY_CONVERSATION_ID: 'conv-1'
      }
      let traded = false
      await adoptSessionToolCaller(standaloneEnv, async () => {
        traded = true
        return { env: null }
      })
      expect(traded).toBe(false)

      // Closed bot session always fails closed even without a token.
      await expect(
        adoptSessionToolCaller(
          {
            ANTIGRAVITY_APP_DATA_DIR: appDataDir,
            ANTIGRAVITY_CONVERSATION_ID: 'conv-bot-closed'
          },
          async () => ({ env: null })
        )
      ).rejects.toThrow(/ran nothing/)
    } finally {
      await rm(appDataDir, { recursive: true, force: true })
    }
  })
})
