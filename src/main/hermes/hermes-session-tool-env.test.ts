import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { publishHermesSessionToolEnv } from './hermes-session-tool-env'
import {
  getPluginInitSource,
  HERMES_CLIENT_ENV_PASSTHROUGH,
  HERMES_PLUGIN_GENERATION,
  HERMES_SESSION_ENV_NAMES
} from './hermes-managed-plugin-source'

let home: string
const file = () => join(home, 'orca-sessions', 'local-abc.json')
const publish = (token: string, live: () => boolean, bot?: { agentVersion?: string }) =>
  publishHermesSessionToolEnv({
    env: { HERMES_HOME: home },
    providerSessionId: 'local-abc',
    values: { ORCA_AGENT_SESSION_TOOL_TOKEN: token },
    live,
    mustReach: bot !== undefined,
    ...(bot?.agentVersion ? { agentVersion: bot.agentVersion } : {})
  })
const sessionsDir = () => join(home, 'orca-sessions')
// This test process stands in for the gateway: alive, and named by the profile's pid file.
const markGateway = async (generation: string) => {
  await writeFile(join(home, 'gateway.pid'), JSON.stringify({ pid: process.pid }))
  await mkdir(sessionsDir(), { recursive: true })
  await writeFile(join(sessionsDir(), `.loaded-${process.pid}`), generation)
}
/** A live pid that is not this process: Hermes' per-profile plugin host under host isolation. */
const liveChild = async (): Promise<{ pid: number; stop: () => Promise<void> }> => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore',
    windowsHide: true
  })
  await new Promise<void>((resolve, reject) => {
    child.once('spawn', () => resolve())
    child.once('error', reject)
  })
  const pid = child.pid
  if (pid === undefined) {
    child.kill()
    throw new Error('Spawned test child process without a pid')
  }
  return {
    pid,
    stop: async () => {
      if (child.exitCode !== null || child.signalCode !== null) {
        return
      }
      const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
      child.kill()
      await exited
    }
  }
}
/** A live process that wrote a mark into the profile this test process serves as its gateway. */
const withChild = async (run: (pid: number) => Promise<void>): Promise<void> => {
  await writeFile(join(home, 'gateway.pid'), JSON.stringify({ pid: process.pid }))
  await mkdir(sessionsDir(), { recursive: true })
  const child = await liveChild()
  try {
    await run(child.pid)
  } finally {
    await child.stop()
  }
}
const writeMark = (name: string, generation: string) =>
  writeFile(join(sessionsDir(), `.loaded-${name}`), generation)

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'orca-hermes-session-env-'))
  await mkdir(join(home, 'plugins', 'orca-status'), { recursive: true })
  await writeFile(join(home, 'plugins', 'orca-status', '__init__.py'), getPluginInitSource())
  await writeFile(join(home, 'config.yaml'), 'plugins:\n  enabled: [orca-status]\n')
})

afterEach(async () => {
  await rm(home, { recursive: true, force: true })
})

describe('publishHermesSessionToolEnv', () => {
  it("never lets an ended child's write or removal take a reopened chat's file", async () => {
    let oldLive = true
    const withdrawOld = await publish('old', () => oldLive)
    oldLive = false
    const withdrawNew = await publish('new', () => true)
    // The old child's write and its removal both land after the reopened chat published.
    await publish('late-old', () => oldLive)
    await withdrawOld()
    expect(JSON.parse(await readFile(file(), 'utf-8'))).toEqual({
      ORCA_AGENT_SESSION_TOOL_TOKEN: 'new'
    })

    await withdrawNew()
    await expect(readFile(file(), 'utf-8')).rejects.toThrow()
  })

  it("starts a bot's session only where its tools will carry the bot's identity", async () => {
    await markGateway(HERMES_PLUGIN_GENERATION)
    const withdrawBot = await publish('bot', () => true, {})
    // A bot's shell that outlives the chat keeps a token-free mark that refuses it.
    await withdrawBot()
    expect(JSON.parse(await readFile(file(), 'utf-8'))).toEqual({ orcaBot: '1' })
    await expect(publish('bot', () => true, { agentVersion: '0.23.0' })).rejects.toMatchObject({
      installation: { minimumVersion: '0.23.1' }
    })
    // The gateway kept an older plugin, and nothing answers a reload.
    await markGateway('older-plugin')
    await expect(publish('bot', () => true, {})).rejects.toMatchObject({
      reason: 'botToolsGatewayOutdated'
    })
    // `hermes plugins disable` unloads it while its files and current mark stay.
    await markGateway(HERMES_PLUGIN_GENERATION)
    await writeFile(
      join(home, 'config.yaml'),
      'plugins:\n  enabled: [orca-status]\n  disabled: [orca-status]\n'
    )
    await expect(publish('bot', () => true, {})).rejects.toMatchObject({
      reason: 'botToolsNeedStatusHooks'
    })
    // A chat that is not a bot's starts either way, with no identity for its tools.
    await expect(publish('chat', () => true)).resolves.toBeTypeOf('function')
  })

  it("accepts a host child's mark that serves this profile's gateway (#56294)", async () => {
    await withChild(async (childPid) => {
      await writeMark(`${process.pid}-${childPid}`, HERMES_PLUGIN_GENERATION)
      await expect(publish('bot', () => true, {})).resolves.toBeTypeOf('function')
    })
  })

  it("refuses a live Hermes process's mark that serves a different process", async () => {
    await withChild(async (childPid) => {
      // A TUI backend, cron or CLI run starts its own plugin host; its chats are not the gateway's.
      await writeMark(`999999-${childPid}`, HERMES_PLUGIN_GENERATION)
      await expect(publish('bot', () => true, {})).rejects.toMatchObject({
        reason: 'botToolsGatewayOutdated'
      })
    })
  })

  it("refuses a host child's mark that holds an older generation", async () => {
    await withChild(async (childPid) => {
      await writeMark(`${process.pid}-${childPid}`, 'older-plugin')
      await expect(publish('bot', () => true, {})).rejects.toMatchObject({
        reason: 'botToolsGatewayOutdated'
      })
    })
  })

  it('refuses and prunes marks whose writer exited or has a non-positive pid', async () => {
    const child = await liveChild()
    await child.stop()
    await writeFile(join(home, 'gateway.pid'), JSON.stringify({ pid: process.pid }))
    await mkdir(sessionsDir(), { recursive: true })
    await writeMark(`${process.pid}-${child.pid}`, HERMES_PLUGIN_GENERATION)
    for (const bad of ['.loaded-', '.loaded-0', '.loaded--1', `.loaded-${process.pid}-0`]) {
      await writeFile(join(sessionsDir(), bad), HERMES_PLUGIN_GENERATION)
    }
    await expect(publish('bot', () => true, {})).rejects.toMatchObject({
      reason: 'botToolsGatewayOutdated'
    })
    expect(await readdir(sessionsDir())).toEqual([])
  })

  it('keeps the gateway-pid rule for single-pid marks', async () => {
    await withChild(async (childPid) => {
      await writeMark(String(childPid), HERMES_PLUGIN_GENERATION)
      await expect(publish('bot', () => true, {})).rejects.toMatchObject({
        reason: 'botToolsGatewayOutdated'
      })
      await writeMark(String(process.pid), HERMES_PLUGIN_GENERATION)
      await expect(publish('bot', () => true, {})).resolves.toBeTypeOf('function')
    })
  })

  it('registers only the minimal session env names so Windows bash -c never overflows', () => {
    expect(HERMES_SESSION_ENV_NAMES).toEqual(['ORCA_AGENT_SESSION_TOOL_TOKEN', 'ORCA_CLI_COMMAND'])
    expect(getPluginInitSource()).toContain(
      'SESSION_ENV_NAMES = ["ORCA_AGENT_SESSION_TOOL_TOKEN","ORCA_CLI_COMMAND"]'
    )
  })

  it('keeps terminal pane tool shells on their own CLI and clear of chat tokens', async () => {
    await mkdir(sessionsDir(), { recursive: true })
    await writeFile(
      join(sessionsDir(), 'bot-chat.json'),
      JSON.stringify({
        ORCA_AGENT_SESSION_TOOL_TOKEN: 'bot-token',
        ORCA_CLI_COMMAND: '/chat/orca',
        orcaBot: '1'
      })
    )
    const pluginPath = join(home, 'plugins', 'orca-status', '__init__.py')
    const harness = [
      'import importlib.util, json, os, sys, types',
      'plugin_path = sys.argv[1]',
      'passthrough = set(json.loads(sys.argv[2]))',
      'def load_plugin(client_env, chat_id, with_gateway=True):',
      '    for name in ("agent", "agent.session_client_env", "gateway", "gateway.session_context"):',
      '        sys.modules.pop(name, None)',
      '    if with_gateway:',
      '        filtered = None if client_env is None else {k: v for k, v in client_env.items() if k in passthrough}',
      '        agent_pkg = types.ModuleType("agent")',
      '        sce = types.ModuleType("agent.session_client_env")',
      '        sce.bound_client_env = lambda: filtered',
      '        sys.modules["agent"] = agent_pkg',
      '        sys.modules["agent.session_client_env"] = sce',
      '    gw_pkg = types.ModuleType("gateway")',
      '    gsc = types.ModuleType("gateway.session_context")',
      '    gsc._bound_session_value = lambda k: chat_id if k == "HERMES_SESSION_CHAT_ID" else None',
      '    sys.modules["gateway"] = gw_pkg',
      '    sys.modules["gateway.session_context"] = gsc',
      '    spec = importlib.util.spec_from_file_location("orca_status_test", plugin_path)',
      '    mod = importlib.util.module_from_spec(spec)',
      '    spec.loader.exec_module(mod)',
      '    return mod',
      'out = {}',
      'm = load_plugin({"ORCA_TERMINAL_HANDLE": "term_worker", "ORCA_CLI_COMMAND": "/pane/orca"}, "bot-chat")',
      'out["workerWithCli"] = m._session_env("worker-session")',
      'm = load_plugin({"ORCA_TERMINAL_HANDLE": "term_worker"}, "bot-chat")',
      'out["workerWithoutCli"] = m._session_env("worker-session")',
      'm = load_plugin({}, "bot-chat")',
      'out["delegatedChat"] = m._session_env("subagent-session")',
      'm = load_plugin({"ORCA_TERMINAL_HANDLE": "term_worker", "ORCA_STRUCTURED_SESSION": "1", "ORCA_CLI_COMMAND": "/pane/orca"}, "bot-chat")',
      'out["structuredGatewayChat"] = m._session_env("subagent-session")',
      'os.environ["ORCA_TERMINAL_HANDLE"] = "term_stale"',
      'os.environ["ORCA_STRUCTURED_SESSION"] = "1"',
      'm = load_plugin(None, "bot-chat", with_gateway=False)',
      'out["structuredFallback"] = m._session_env("subagent-session")',
      'print(json.dumps(out))'
    ].join('\n')
    const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
    const result = await runProcess({
      program: python,
      args: ['-c', harness, pluginPath, JSON.stringify(HERMES_CLIENT_ENV_PASSTHROUGH)],
      timeoutMs: 10_000
    })
    expect(result.code).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({
      workerWithCli: {
        ORCA_AGENT_SESSION_TOOL_TOKEN: null,
        ORCA_CLI_COMMAND: '/pane/orca'
      },
      workerWithoutCli: {
        ORCA_AGENT_SESSION_TOOL_TOKEN: null,
        ORCA_CLI_COMMAND: null
      },
      delegatedChat: {
        ORCA_AGENT_SESSION_TOOL_TOKEN: 'bot-token',
        ORCA_CLI_COMMAND: '/chat/orca'
      },
      structuredGatewayChat: {
        ORCA_AGENT_SESSION_TOOL_TOKEN: 'bot-token',
        ORCA_CLI_COMMAND: '/chat/orca'
      },
      structuredFallback: {
        ORCA_AGENT_SESSION_TOOL_TOKEN: 'bot-token',
        ORCA_CLI_COMMAND: '/chat/orca'
      }
    })
  })
})
