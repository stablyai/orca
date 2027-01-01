import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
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

  it('adopts Antigravity file tokens only under ORCA_SHARED_TOOL_PROCESS_PROVIDER=antigravity and fails closed on missing or unreadable files', async () => {
    const appDataDir = await mkdtemp(join(tmpdir(), 'orca-agy-caller-'))
    const lockedFile = join(appDataDir, 'orca-sessions', 'conv-sandboxed.json')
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
      await writeFile(lockedFile, JSON.stringify({ ORCA_AGENT_SESSION_TOOL_TOKEN: 'locked' }))

      // Inside a shared Antigravity server: reads token from file and trades it.
      const sharedEnv: NodeJS.ProcessEnv = {
        ORCA_SHARED_TOOL_PROCESS_PROVIDER: 'antigravity',
        ORCA_STRUCTURED_SESSION: '1',
        ANTIGRAVITY_APP_DATA_DIR: appDataDir,
        ANTIGRAVITY_CONVERSATION_ID: 'conv-1',
        ORCA_AGENT_SESSION_ID: 'stale-other-chat'
      }
      await adoptSessionToolCaller(sharedEnv, async (token) =>
        token === 'agy-token-1' ? { env: { ORCA_AGENT_SESSION_ID: 'agy-chat-1' } } : { env: null }
      )
      expect(sharedEnv.ORCA_AGENT_SESSION_ID).toBe('agy-chat-1')
      expect(sharedEnv.ORCA_USER_DATA_PATH).toBe('/orca-agy')

      // Standalone terminal or nested non-Antigravity structured session ignores Antigravity's file.
      for (const extra of [{}, { ORCA_STRUCTURED_SESSION: '1' }]) {
        const env: NodeJS.ProcessEnv = {
          ...extra,
          ANTIGRAVITY_APP_DATA_DIR: appDataDir,
          ANTIGRAVITY_CONVERSATION_ID: 'conv-1'
        }
        let traded = false
        await adoptSessionToolCaller(env, async () => {
          traded = true
          return { env: null }
        })
        expect(traded).toBe(false)
      }

      // Under ORCA_SHARED_TOOL_PROCESS_PROVIDER=antigravity: missing id, absent file, and closed-bot
      // sentinel ALL fail closed (never falling through as CLI owner).
      const noTrade = async () => ({ env: null })
      await expect(
        adoptSessionToolCaller(
          {
            ORCA_SHARED_TOOL_PROCESS_PROVIDER: 'antigravity',
            ANTIGRAVITY_APP_DATA_DIR: appDataDir
          },
          noTrade
        )
      ).rejects.toThrow(/ran nothing/)
      await expect(
        adoptSessionToolCaller(
          {
            ORCA_SHARED_TOOL_PROCESS_PROVIDER: 'antigravity',
            ANTIGRAVITY_APP_DATA_DIR: appDataDir,
            ANTIGRAVITY_CONVERSATION_ID: 'conv-absent'
          },
          noTrade
        )
      ).rejects.toThrow(/ran nothing/)
      await expect(
        adoptSessionToolCaller(
          {
            ORCA_SHARED_TOOL_PROCESS_PROVIDER: 'antigravity',
            ANTIGRAVITY_APP_DATA_DIR: appDataDir,
            ANTIGRAVITY_CONVERSATION_ID: 'conv-bot-closed'
          },
          noTrade
        )
      ).rejects.toThrow(/ran nothing/)

      // Simulating macOS Seatbelt sandbox blocking reads (EACCES): must fail closed, never become owner.
      if (process.platform !== 'win32' && process.getuid?.() !== 0) {
        await chmod(lockedFile, 0o000)
        await expect(
          adoptSessionToolCaller(
            {
              ORCA_SHARED_TOOL_PROCESS_PROVIDER: 'antigravity',
              ANTIGRAVITY_APP_DATA_DIR: appDataDir,
              ANTIGRAVITY_CONVERSATION_ID: 'conv-sandboxed'
            },
            noTrade
          )
        ).rejects.toThrow(/BypassSandbox: true/)
      }
    } finally {
      await chmod(lockedFile, 0o600).catch(() => undefined)
      await rm(appDataDir, { recursive: true, force: true })
    }
  })

  it("names a GJC chat by its session's file, whichever chat started the shared broker", async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-gjc-caller-'))
    try {
      await mkdir(join(home, 'orca-sessions'))
      const publish = (id: string, values: object) =>
        writeFile(join(home, 'orca-sessions', `${id}.json`), JSON.stringify(values))
      await publish('chat-b', { ORCA_AGENT_SESSION_TOOL_TOKEN: 'token-b' })
      await publish('closed-bot', { orcaBot: '1' })
      await writeFile(join(home, 'orca-sessions', 'invalid.json'), '{')
      await publish('no-identity', {})
      await mkdir(join(home, 'orca-sessions', 'unreadable.json'))
      const env: NodeJS.ProcessEnv = {
        GJC_CODING_AGENT_DIR: home,
        GJC_SESSION_ID: 'chat-b',
        ORCA_AGENT_SESSION_ID: 'chat-a',
        ORCA_TERMINAL_HANDLE: 'term_a'
      }
      await adoptSessionToolCaller(env, async (token) =>
        token === 'token-b' ? { env: { ORCA_AGENT_SESSION_ID: 'chat-b' } } : { env: null }
      )
      expect(env.ORCA_AGENT_SESSION_ID).toBe('chat-b')
      expect(env.ORCA_TERMINAL_HANDLE).toBeUndefined()
      const refused = async () => ({ env: null })
      await expect(
        adoptSessionToolCaller(
          { GJC_CODING_AGENT_DIR: home, GJC_SESSION_ID: 'closed-bot' },
          refused
        )
      ).rejects.toThrow(/ran nothing/)
      for (const sessionId of ['invalid', 'no-identity', 'unreadable']) {
        await expect(
          adoptSessionToolCaller({ GJC_CODING_AGENT_DIR: home, GJC_SESSION_ID: sessionId }, refused)
        ).rejects.toThrow(/ran nothing/)
      }
      await expect(
        adoptSessionToolCaller({ GJC_CODING_AGENT_DIR: home, GJC_SESSION_ID: 'terminal' }, refused)
      ).resolves.toBeUndefined()

      expect(env.ORCA_AGENT_SESSION_ID).toBe('chat-b')
      // A relative GJC_CODING_AGENT_DIR resolves against the user home exactly as the publisher does.
      const defaultHome = await mkdtemp(join(tmpdir(), 'orca-gjc-caller-default-'))
      try {
        await mkdir(join(defaultHome, '.gjc', 'agent', 'orca-sessions'), { recursive: true })
        await writeFile(
          join(defaultHome, '.gjc', 'agent', 'orca-sessions', 'chat-b.json'),
          JSON.stringify({ ORCA_AGENT_SESSION_TOOL_TOKEN: 'token-b' })
        )
        const relativeEnv: NodeJS.ProcessEnv = {
          HOME: defaultHome,
          GJC_CODING_AGENT_DIR: 'relative-agent-dir',
          GJC_SESSION_ID: 'chat-b'
        }
        await adoptSessionToolCaller(relativeEnv, async (token) =>
          token === 'token-b' ? { env: { ORCA_AGENT_SESSION_ID: 'chat-b' } } : { env: null }
        )
        expect(relativeEnv.ORCA_AGENT_SESSION_ID).toBe('chat-b')
      } finally {
        await rm(defaultHome, { recursive: true, force: true })
      }

      // A Hermes bot shell that also inherits GJC variables must still be refused, never adopting GJC's caller.
      const hermesHome = await mkdtemp(join(tmpdir(), 'orca-hermes-bot-'))
      try {
        await mkdir(join(hermesHome, 'orca-sessions'))
        await writeFile(
          join(hermesHome, 'orca-sessions', 'hermes-bot.json'),
          JSON.stringify({ orcaBot: '1' })
        )
        let traded = false
        await expect(
          adoptSessionToolCaller(
            {
              HERMES_HOME: hermesHome,
              HERMES_SESSION_ID: 'hermes-bot',
              GJC_CODING_AGENT_DIR: home,
              GJC_SESSION_ID: 'chat-b'
            },
            async () => {
              traded = true
              return { env: { ORCA_AGENT_SESSION_ID: 'chat-b' } }
            }
          )
        ).rejects.toThrow(/ran nothing/)
        expect(traded).toBe(false)
      } finally {
        await rm(hermesHome, { recursive: true, force: true })
      }
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })
})
