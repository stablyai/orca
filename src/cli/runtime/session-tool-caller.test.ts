import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { sharedToolProcessSessionEnv } from '../../main/runtime/agent-session/environment/shared-tool-process-session-env'
import { runCliMain } from '../cli-main'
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
})

it('refuses offline recovery from a shared chat and explains how to select the right data folder', async () => {
  const cache = join(homedir(), '.cache', 'orca-jobs')
  await mkdir(cache, { recursive: true })
  const root = await mkdtemp(join(cache, 'orca-offline-caller-'))
  const env = process.env
  const exitCode = process.exitCode
  using output = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    const { tools } = sharedToolProcessSessionEnv(
      { ORCA_AGENT_SESSION_ID: 'chat', ORCA_USER_DATA_PATH: root },
      'session-token'
    )
    process.env = {
      ORCA_BACKGROUND_LAUNCH: '1',
      ...Object.fromEntries(
        Object.entries(tools).filter((entry): entry is [string, string] => entry[1] !== null)
      )
    }
    await runCliMain(['profile', 'state', 'exports', '--json'], root)
    expect(process.exitCode).toBe(1)
    const result = JSON.parse(String(output.mock.calls.at(-1)?.[0]))
    expect(result.ok).toBe(false)
    expect(result.error).toEqual({
      code: 'session_tool_caller_unavailable',
      message: 'This terminal belongs to an Orca chat, and Orca is closed, so it ran nothing.',
      data: {
        nextSteps: [
          "Run the same command in your system's terminal app. If Orca keeps its data in a custom folder, set ORCA_USER_DATA_PATH to that folder first."
        ]
      }
    })
  } finally {
    process.env = env
    process.exitCode = exitCode
    await rm(root, { recursive: true, force: true })
  }
})
