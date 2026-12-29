import { execFile, spawn } from 'node:child_process'
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { publishHermesSessionToolEnv } from './hermes-session-tool-env'
import { acpProcessEnvironment } from '../acp/launch/acp-launch-invocation'
import { resolveProviderChildEnv } from '../provider-process/provider-process-launch'
import { getPluginInitSource, HERMES_PLUGIN_GENERATION } from './hermes-managed-plugin-source'

const execFileAsync = promisify(execFile)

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
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], {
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
  it('keeps the gateway credential-free regardless of which project starts it', () => {
    const sharedToolProcess = {
      publishSessionEnv: publishHermesSessionToolEnv,
      sessionEnvGap: async () => null
    }
    const baseEnv = {
      INFISICAL_TOKEN: 'synthetic-inherited',
      INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN: 'synthetic-universal',
      TOKEN: 'unrelated-app-variable'
    }
    const requests: Parameters<typeof acpProcessEnvironment>[0][] = [
      {
        spec: { sharedToolProcess },
        env: {},
        envToDelete: ['INFISICAL_TOKEN', 'INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN']
      },
      {
        spec: { sharedToolProcess },
        env: { INFISICAL_TOKEN: 'synthetic-overlay' },
        envToDelete: []
      }
    ]
    for (const order of [requests, requests.toReversed()]) {
      for (const request of order) {
        expect(resolveProviderChildEnv(acpProcessEnvironment(request), baseEnv)).toEqual({
          TOKEN: 'unrelated-app-variable'
        })
      }
    }
    expect(
      resolveProviderChildEnv(
        acpProcessEnvironment({
          spec: {},
          env: {},
          envToDelete: []
        }),
        baseEnv
      )
    ).toEqual(baseEnv)
  })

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

  it('isolates per-session ORCA_CHAT_SCRATCH_DIR and inline visuals prompt sections in Python', async () => {
    await markGateway(HERMES_PLUGIN_GENERATION)
    const withdrawA = await publishHermesSessionToolEnv({
      env: { HERMES_HOME: home },
      providerSessionId: 'chat-a',
      values: {
        ORCA_AGENT_SESSION_TOOL_TOKEN: 'tok-a',
        ORCA_CLI_COMMAND: '/bin/orca',
        ORCA_CHAT_SCRATCH_DIR: '/scratch/a',
        INFISICAL_TOKEN: null,
        INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN: null,
        orcaVisualsPrompt: '## Inline visuals\nUse /scratch/a'
      },
      live: () => true,
      mustReach: false
    })
    const withdrawB = await publishHermesSessionToolEnv({
      env: { HERMES_HOME: home },
      providerSessionId: 'chat-b',
      values: {
        ORCA_AGENT_SESSION_TOOL_TOKEN: 'tok-b',
        ORCA_CLI_COMMAND: '/bin/orca',
        ORCA_CHAT_SCRATCH_DIR: null
      },
      live: () => true,
      mustReach: false
    })
    await writeFile(join(sessionsDir(), 'closed-bot.json'), JSON.stringify({ orcaBot: '1' }))
    try {
      const pluginFile = join(home, 'plugins', 'orca-status', '__init__.py')
      const script = [
        'import importlib.util, json, os, sys, types',
        'spec = importlib.util.spec_from_file_location("orca_status", sys.argv[1])',
        'mod = importlib.util.module_from_spec(spec)',
        'spec.loader.exec_module(mod)',
        'state = {}',
        'class Ctx:',
        '    def register_hook(self, name, cb): pass',
        '    def register_session_env(self, names, fn): state["env_names"] = list(names); state["env_fn"] = fn',
        '    def register_system_prompt_section(self, sid, fn): state["prompt_id"] = sid; state["prompt_fn"] = fn',
        'mod.register(Ctx())',
        'class FailingPromptCtx(Ctx):',
        '    def register_system_prompt_section(self, sid, fn): raise RuntimeError("boom")',
        'mod.register(FailingPromptCtx())',
        'mark_exists_after_prompt_error = os.path.isfile(mod.LOADED_MARK)',
        'secret_keys = ["INFISICAL_TOKEN", "INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN"]',
        'assert all(key in state["env_names"] for key in secret_keys)',
        'def isolated_env(session_id):',
        '    env = state["env_fn"](session_id)',
        '    assert all(env.pop(key) is None for key in secret_keys)',
        '    return env',
        'mp = types.MappingProxyType',
        'print(json.dumps({',
        '    "prompt_id": state["prompt_id"],',
        '    "mark_exists_after_prompt_error": mark_exists_after_prompt_error,',
        '    "env_a": isolated_env("chat-a"),',
        '    "env_b": isolated_env("chat-b"),',
        '    "env_non_orca": isolated_env("plain-cli"),',
        '    "env_closed_bot": isolated_env("closed-bot"),',
        '    "prompt_a_proxy": state["prompt_fn"](mp({"session_id": "chat-a"})),',
        '    "prompt_a_dict": state["prompt_fn"]({"session_id": "chat-a"}),',
        '    "prompt_non_mapping": state["prompt_fn"](None),',
        '    "prompt_compacted": state["prompt_fn"](mp({"session_id": "compacted-1", "conversation_id": "chat-a"})),',
        '    "prompt_b": state["prompt_fn"](mp({"session_id": "chat-b", "conversation_id": "chat-a"})),',
        '    "prompt_non_orca": state["prompt_fn"](mp({"session_id": "plain-cli"})),',
        '    "prompt_closed_bot": state["prompt_fn"](mp({"session_id": "closed-bot", "conversation_id": "chat-a"}))',
        '}))'
      ].join('\n')

      const candidates =
        process.platform === 'win32'
          ? [['py', '-3'], ['python3'], ['python']]
          : [['python3'], ['python']]
      let interpreter: readonly string[] | null = null
      for (const [bin, ...args] of candidates) {
        try {
          const probe = await execFileAsync(
            bin,
            [...args, '-c', 'import sys; print(sys.version_info[0])'],
            { windowsHide: true, timeout: 5000 }
          )
          if (probe.stdout.trim() === '3') {
            interpreter = [bin, ...args]
            break
          }
        } catch {
          continue
        }
      }
      if (interpreter === null) {
        if (process.platform === 'win32') {
          return
        }
        throw new Error('python3 is required to verify the Hermes plugin source')
      }
      const [pythonBin, ...pythonArgs] = interpreter
      const { stdout } = await execFileAsync(pythonBin, [...pythonArgs, '-c', script, pluginFile], {
        windowsHide: true,
        timeout: 5000
      })
      expect(JSON.parse(stdout)).toEqual({
        prompt_id: 'orca.inline-visuals',
        mark_exists_after_prompt_error: true,
        env_a: {
          ORCA_AGENT_SESSION_TOOL_TOKEN: 'tok-a',
          ORCA_CLI_COMMAND: '/bin/orca',
          ORCA_CHAT_SCRATCH_DIR: '/scratch/a'
        },
        env_b: {
          ORCA_AGENT_SESSION_TOOL_TOKEN: 'tok-b',
          ORCA_CLI_COMMAND: '/bin/orca',
          ORCA_CHAT_SCRATCH_DIR: null
        },
        env_non_orca: {
          ORCA_AGENT_SESSION_TOOL_TOKEN: null,
          ORCA_CHAT_SCRATCH_DIR: null
        },
        env_closed_bot: {
          ORCA_AGENT_SESSION_TOOL_TOKEN: null,
          ORCA_CHAT_SCRATCH_DIR: null
        },
        prompt_a_proxy: '## Inline visuals\nUse /scratch/a',
        prompt_a_dict: '## Inline visuals\nUse /scratch/a',
        prompt_non_mapping: '',
        prompt_compacted: '## Inline visuals\nUse /scratch/a',
        prompt_b: '',
        prompt_non_orca: '',
        prompt_closed_bot: ''
      })
      await withdrawA()
      const { stdout: withdrawn } = await execFileAsync(
        pythonBin,
        [...pythonArgs, '-c', script, pluginFile],
        { windowsHide: true, timeout: 5000 }
      )
      expect(JSON.parse(withdrawn).env_a).toEqual({
        ORCA_AGENT_SESSION_TOOL_TOKEN: null,
        ORCA_CHAT_SCRATCH_DIR: null
      })
    } finally {
      await withdrawA()
      await withdrawB()
    }
  })
})
