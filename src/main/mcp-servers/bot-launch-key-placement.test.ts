// Where a bot launch's two keys land in each agent's real launch: the relay key only in the MCP
// config the agent reads, the identity key only where the agent's commands see it.
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import type * as Os from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'
import { acpStructuredLaunchPart } from '../acp/launch/acp-structured-launch-resolution'
import { codexStructuredLaunchPart } from '../codex/structured/launch/codex-structured-launch-resolution'
import { NO_LINKED_SKILLS } from '../native-chat/native-chat-skill-roots'
import { buildPiRpcLaunch } from '../pi/rpc/launch/rpc-launch'
import { piRpcLaunchPart } from '../pi/rpc/launch/rpc-launch-resolution'
import { PI_BOT_TOOLS_EXTENSION_SOURCE } from '../bots/tools/bot-tools-pi'
import type { StructuredAgentLaunchBasis } from '../runtime/agent-session/launch/structured-agent-launch-composition'
import { SessionMcpTools } from './session-mcp-tools'

const state = vi.hoisted(() => ({ homeDir: '' }))
vi.mock('node:os', async (importOriginal) => {
  const os = await importOriginal<typeof Os>()
  return { ...os, homedir: () => state.homeDir }
})

const RELAY_KEY = 'relay-key-for-test'
const IDENTITY_KEY = 'identity-key-for-test'
const relay = {
  grant: async () => ({ origin: 'http://127.0.0.1:1', token: RELAY_KEY, identity: IDENTITY_KEY })
}
const calendar = {
  name: 'calendar',
  url: 'https://calendar.example/mcp',
  transport: 'http' as const,
  credential: 'calendar-credential'
}

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'bot-launch-keys-'))
  state.homeDir = join(root, 'home')
  mkdirSync(state.homeDir, { recursive: true })
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

async function botBasis(
  agent: string,
  accountHome: unknown = { variable: 'HOME', path: join(root, 'account') }
): Promise<StructuredAgentLaunchBasis> {
  const cwd = join(root, 'bot-home')
  mkdirSync(cwd, { recursive: true })
  const env = { HOME: state.homeDir, USERPROFILE: state.homeDir, PATH: '' }
  const tools = await SessionMcpTools.for(
    relay,
    { bot: { botId: 'scout', folder: cwd }, agent },
    { own: [calendar] }
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: launch parts read only these record fields.
  const record = {
    sessionId: 's1',
    provider: agent,
    location: { workspaceId: 'w1', executionHostId: 'local' },
    accountHome,
    providerHandleChain: []
  } as never
  return {
    record,
    launchDirectory: async () => cwd,
    baseEnvironment: async () => ({ ...env }),
    launchEnv: () => ({}),
    environment: async () => ({ ...env }),
    visuals: async () => null,
    instructions: async () => null,
    toolServers: async () => tools,
    linkedSkills: async () => NO_LINKED_SKILLS,
    ownSkills: async () => [],
    linkedSkillsRefused: () => {},
    commandSettings: () => ({}),
    readOnly: null,
    toolFree: false,
    permissionMode: 'own'
  }
}

const identity = (agent: string) => ({
  sessionId: 's1',
  workspaceId: 'w1',
  hostId: 'local',
  agent,
  providerHandle: null
})

/** Every place a launch puts values the agent or its commands can read, as text. */
const holds = (value: unknown, key: string): boolean => JSON.stringify(value).includes(key)

describe('a bot launch’s keys, in each agent’s real launch', () => {
  it('Codex: relay key in thread config only, identity key in its commands’ env only', async () => {
    const part = codexStructuredLaunchPart({
      resolveLaunchArgs: () => [],
      savedSession: { hasProviderTurn: async () => false },
      resolveCommand: () => ({ command: 'codex', prefixArgs: [] })
    })
    const resolved = await part(
      await botBasis('codex', { variable: 'CODEX_HOME', path: join(root, 'account') }),
      identity('codex')
    )
    expect(resolved.launch.threadConfig?.['mcp_servers.calendar.http_headers']).toEqual({
      authorization: `Bearer ${RELAY_KEY}`
    })
    expect(resolved.commandEnv).toEqual({ ORCA_BOT_TOOLS_TOKEN: IDENTITY_KEY })
    expect(holds(resolved.env, RELAY_KEY) || holds(resolved.env, IDENTITY_KEY)).toBe(false)
    expect(holds(resolved.commandEnv, RELAY_KEY)).toBe(false)
  })

  it.each(['opencode', 'cursor', 'dsh', 'antigravity'])(
    '%s: relay key in the ACP session’s servers only, identity key in its env',
    async (agent) => {
      const spec = acpLaunchSpecFor(agent)
      expect(spec).not.toBeNull()
      const part = acpStructuredLaunchPart(spec!, {
        savedSession: { hasProviderTurn: async () => false },
        resolveCommand: () => join(root, 'bin', agent),
        resolveLaunchArgs: () => [],
        probeVersion: async () => ({ status: 'supported', version: '99.0.0' }),
        inheritedEnv: {},
        dataDirectory: join(root, 'state')
      })
      const env = { HOME: state.homeDir, USERPROFILE: state.homeDir, PATH: '' }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each spec resolves its own account home from the launch env.
      const resolveHome = spec!.account?.resolve as unknown as (input: object) => Promise<unknown>
      const accountHome = await resolveHome({ launchEnv: env, env })
      const resolved = await part(await botBasis(agent, accountHome), identity(agent))
      expect(holds(resolved.launch.mcpServers, `Bearer ${RELAY_KEY}`)).toBe(true)
      expect(resolved.env.ORCA_BOT_TOOLS_TOKEN).toBe(IDENTITY_KEY)
      expect(holds(resolved.env, RELAY_KEY)).toBe(false)
    }
  )

  it('Pi: nothing in its start environment holds the relay key; a handoff file its extension takes does', async () => {
    const part = piRpcLaunchPart({
      resolveCommand: () => join(root, 'bin', 'pi'),
      probeVersion: async () => ({ version: '1.8.0' }),
      ensureBackgroundWorkBridge: async () => null,
      dataDirectory: join(root, 'data')
    })
    const resolved = await part(
      await botBasis('pi', { variable: 'PI_CODING_AGENT_DIR', path: join(root, 'account') }),
      identity('pi')
    )
    const spawned = buildPiRpcLaunch({ ...resolved.launch, cwd: root, env: resolved.env })
    expect(holds(spawned.env, RELAY_KEY)).toBe(false)
    expect(holds(spawned.args, RELAY_KEY)).toBe(false)
    expect(spawned.env?.ORCA_BOT_TOOLS_TOKEN).toBe(IDENTITY_KEY)

    // The extension Pi loads reads the handoff once, removes it, and registers the servers.
    const handoff = spawned.env?.ORCA_PI_BOT_TOOLS_FILE
    expect(handoff).toBeDefined()
    // Resolving writes nothing; the start that owns the launch writes the handoff.
    await expect(readFile(handoff!, 'utf8')).rejects.toThrow()
    await resolved.launch.writeHandoff?.()
    if (process.platform !== 'win32') {
      expect(statSync(handoff!).mode & 0o077).toBe(0)
    }
    const extension = join(root, 'extension.mjs')
    writeFileSync(extension, PI_BOT_TOOLS_EXTENSION_SOURCE)
    const registered: [string, unknown][] = []
    process.env.ORCA_PI_BOT_TOOLS_FILE = handoff
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the module is the extension source written just above, whose default export takes Pi's API.
      const loaded = (await import(`${pathToFileURL(extension).href}?${Date.now()}`)) as {
        default: (pi: { registerMcpServer: (name: string, config: unknown) => void }) => void
      }
      loaded.default({ registerMcpServer: (name, config) => registered.push([name, config]) })
    } finally {
      delete process.env.ORCA_PI_BOT_TOOLS_FILE
      Reflect.deleteProperty(globalThis, Symbol.for('orca.ORCA_PI_BOT_TOOLS_FILE'))
    }
    expect(registered).toEqual([
      [
        'calendar',
        {
          url: 'http://127.0.0.1:1/bot-tools/calendar-credential/mcp',
          headers: { authorization: `Bearer ${RELAY_KEY}` }
        }
      ]
    ])
    await expect(readFile(handoff!, 'utf8')).rejects.toThrow()
  })

  it('Pi: a launch that never spawns removes its handoff', async () => {
    const part = piRpcLaunchPart({
      resolveCommand: () => join(root, 'bin', 'pi'),
      probeVersion: async () => ({ version: '1.8.0' }),
      ensureBackgroundWorkBridge: async () => null,
      dataDirectory: join(root, 'data')
    })
    const resolved = await part(
      await botBasis('pi', { variable: 'PI_CODING_AGENT_DIR', path: join(root, 'account') }),
      identity('pi')
    )
    const handoff = buildPiRpcLaunch({ ...resolved.launch, cwd: root, env: resolved.env }).env
      ?.ORCA_PI_BOT_TOOLS_FILE
    expect(handoff).toBeDefined()
    await resolved.launch.writeHandoff?.()
    await resolved.launch.release?.()
    await expect(readFile(handoff!, 'utf8')).rejects.toThrow()
  })
})
