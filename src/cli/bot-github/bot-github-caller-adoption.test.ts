import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { runCliMain } from '../cli-main'

type Captured = {
  signInParams: unknown
  ask: ((repository: string) => Promise<unknown>) | undefined
}
const captured = vi.hoisted((): Captured => ({ signInParams: undefined, ask: undefined }))

vi.mock('../runtime/client', () => ({
  RuntimeClient: class {
    async call(method: string, params: unknown) {
      if (method === 'agentSession.toolCaller') {
        return {
          result: {
            env: {
              ORCA_AGENT_SESSION_ID: 'chat-1',
              ORCA_BOT_TOOLS_TOKEN: 'bot-secret'
            }
          }
        }
      }
      if (method === 'bots.github.signIn') {
        captured.signInParams = params
        return { result: { as: 'bot' } }
      }
      throw new Error(`unexpected RPC ${method}`)
    }
  }
}))

vi.mock('./bot-gh', () => ({
  runBotGh: async (_args: string[], ask: (repository: string) => Promise<unknown>) => {
    captured.ask = ask
    await ask('acme/web')
    return 0
  }
}))

afterEach(() => {
  vi.unstubAllEnvs()
  process.exitCode = undefined
  captured.signInParams = undefined
  captured.ask = undefined
})

it('adopts the GJC session caller before reading a bot identity for gh commands', async () => {
  const home = await mkdtemp(join(tmpdir(), 'orca-bot-gh-caller-'))
  try {
    await mkdir(join(home, 'orca-sessions'))
    await writeFile(
      join(home, 'orca-sessions', 'chat-1.json'),
      JSON.stringify({ ORCA_AGENT_SESSION_TOOL_TOKEN: 'session-token' })
    )
    vi.stubEnv('GJC_CODING_AGENT_DIR', home)
    vi.stubEnv('GJC_SESSION_ID', 'chat-1')
    vi.stubEnv('ORCA_AGENT_SESSION_ID', '')
    vi.stubEnv('ORCA_BOT_TOOLS_TOKEN', '')
    await runCliMain(['bot-gh', 'pr', 'view', '1'], process.cwd())
    expect(process.exitCode).toBe(0)
    expect(process.env.ORCA_AGENT_SESSION_ID).toBe('chat-1')
    expect(captured.signInParams).toEqual({ botToken: 'bot-secret', repository: 'acme/web' })
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
