import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { publishHermesSessionToolEnv } from './hermes-session-tool-env'
import {
  getPluginInitSource,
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
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  await new Promise((done) => child.once('spawn', done))
  return {
    pid: child.pid!,
    stop: async () => {
      child.kill()
      if (child.exitCode === null) {
        await new Promise((done) => child.once('exit', done))
      }
    }
  }
}
/** A live process that wrote a mark into the profile this test process serves as its gateway. */
const withChild = async (run: (pid: number) => Promise<void>): Promise<void> => {
  const child = await liveChild()
  await writeFile(join(home, 'gateway.pid'), JSON.stringify({ pid: process.pid }))
  await mkdir(sessionsDir(), { recursive: true })
  try {
    await run(child.pid)
  } finally {
    await child.stop()
  }
}
const writeMark = (writerPid: number, mark: string) =>
  writeFile(join(sessionsDir(), `.loaded-${writerPid}`), mark)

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
      await writeMark(childPid, `${HERMES_PLUGIN_GENERATION} ${process.pid}`)
      await expect(publish('bot', () => true, {})).resolves.toBeTypeOf('function')
    })
  })

  it("refuses a live Hermes process's mark that serves a different process", async () => {
    await withChild(async (childPid) => {
      // A TUI backend, cron or CLI run starts its own plugin host; its chats are not the gateway's.
      await writeMark(childPid, `${HERMES_PLUGIN_GENERATION} 999999`)
      await expect(publish('bot', () => true, {})).rejects.toMatchObject({
        reason: 'botToolsGatewayOutdated'
      })
    })
  })

  it("refuses a host child's mark that holds an older generation", async () => {
    await withChild(async (childPid) => {
      await writeMark(childPid, `older-plugin ${process.pid}`)
      await expect(publish('bot', () => true, {})).rejects.toMatchObject({
        reason: 'botToolsGatewayOutdated'
      })
    })
  })

  it('refuses a mark whose writing process has exited', async () => {
    const child = await liveChild()
    await child.stop()
    await writeFile(join(home, 'gateway.pid'), JSON.stringify({ pid: process.pid }))
    await mkdir(sessionsDir(), { recursive: true })
    await writeMark(child.pid, `${HERMES_PLUGIN_GENERATION} ${process.pid}`)
    await expect(publish('bot', () => true, {})).rejects.toMatchObject({
      reason: 'botToolsGatewayOutdated'
    })
  })

  it('keeps the gateway-pid rule for the mark an older plugin wrote', async () => {
    await withChild(async (childPid) => {
      // The old format names no served process, so only the gateway's own pid can carry it.
      await writeMark(childPid, HERMES_PLUGIN_GENERATION)
      await expect(publish('bot', () => true, {})).rejects.toMatchObject({
        reason: 'botToolsGatewayOutdated'
      })
      await writeMark(process.pid, HERMES_PLUGIN_GENERATION)
      await expect(publish('bot', () => true, {})).resolves.toBeTypeOf('function')
    })
  })

  it('registers only the minimal session env names so Windows bash -c never overflows', () => {
    expect(HERMES_SESSION_ENV_NAMES).toEqual(['ORCA_AGENT_SESSION_TOOL_TOKEN', 'ORCA_CLI_COMMAND'])
    expect(getPluginInitSource()).toContain(
      'SESSION_ENV_NAMES = ["ORCA_AGENT_SESSION_TOOL_TOKEN","ORCA_CLI_COMMAND"]'
    )
  })
})
