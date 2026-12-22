import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  getAppEnvironment,
  hasAppEnvironment,
  setAppEnvironment,
  type AppEnvironment
} from '../../shared/app-lifecycle/app-environment'
import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { makeTestBot } from './bot.test-fixture'
import { botSessionInstructions } from './bot-session-instructions'
import { lookAroundPrompt } from './bot-look-around-prompt'

const APP_ENV_SLOT = Symbol.for('orca.host.appEnvironment')
const ORCA_CLI_SHELL_LAUNCHER = '"${ORCA_CLI_COMMAND:-orca}"'

const launched = () => ({ launched: () => {}, linkedSkillsLaunched: () => {} })

async function instructionsFor(
  agent: 'codex' | 'claude',
  location: { executionHostId: ExecutionHostId; wslDistro: string | null }
): Promise<string> {
  const bot = makeTestBot({ id: `bot-${agent}`, agent, folderWorkspaceId: `home-${agent}` })
  return (
    (await botSessionInstructions(
      launched(),
      [bot],
      {
        sessionId: `session-${agent}`,
        provider: agent,
        location: { ...location, workspaceId: folderWorkspaceKey(bot.folderWorkspaceId) },
        providerHandleChain: [],
        instructionsEachStart: false
      },
      '/tmp/bot-home',
      null,
      { readText: async () => null }
    )) ?? ''
  )
}

function withLauncher(launcher: string): void {
  const base: AppEnvironment = {
    getPath: (name) =>
      name === 'userData'
        ? `/tmp/orca-user-data-${encodeURIComponent(launcher)}`
        : '/tmp/orca-user-data',
    getAppPath: () => '/tmp/orca-app',
    getVersion: () => '0.0.0-test',
    isPackaged: () => true,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => [],
    getCliLauncherPath: () => launcher
  }
  setAppEnvironment(base)
}

describe('bot instructions resolve the session CLI path', () => {
  let previousEnv: AppEnvironment | null = null

  beforeEach(() => {
    previousEnv = hasAppEnvironment() ? getAppEnvironment() : null
  })

  afterEach(() => {
    if (previousEnv) {
      setAppEnvironment(previousEnv)
    } else {
      Reflect.deleteProperty(globalThis, APP_ENV_SLOT)
    }
  })

  it('renders a plain launcher path unquoted for local Codex on macOS and Linux', async () => {
    const launcher = '/Applications/OrcaCLI/bin/orca'
    withLauncher(launcher)
    if (process.platform === 'win32') {
      const preamble = await instructionsFor('codex', { executionHostId: 'local', wslDistro: null })
      expect(preamble).not.toContain(launcher)
      expect(preamble).not.toContain('Run Orca CLI commands as')
      expect(
        lookAroundPrompt({
          focus: '',
          history: { open: [], started: [], dismissed: [] },
          agent: 'codex'
        })
      ).toContain('`orca bot connectors|list|chats`')
      return
    }
    const preamble = await instructionsFor('codex', { executionHostId: 'local', wslDistro: null })
    expect(preamble).toContain(`Run Orca CLI commands as \`${launcher}\` (written \`orca\` below).`)
    expect(preamble).not.toContain(ORCA_CLI_SHELL_LAUNCHER)
    expect(
      lookAroundPrompt({
        focus: '',
        history: { open: [], started: [], dismissed: [] },
        agent: 'codex'
      })
    ).toContain(`\`${launcher} bot connectors|list|chats\``)
  })

  it('keeps the shell launcher when the local path needs quotes', async () => {
    const launcher = "/Applications/Orca's CLI/bin/orca"
    withLauncher(launcher)
    const codex = await instructionsFor('codex', { executionHostId: 'local', wslDistro: null })
    if (process.platform === 'win32') {
      expect(codex).not.toContain(launcher)
    } else {
      expect(codex).toContain(
        `Run Orca CLI commands as \`${ORCA_CLI_SHELL_LAUNCHER}\` (written \`orca\` below).`
      )
      expect(
        lookAroundPrompt({
          focus: '',
          history: { open: [], started: [], dismissed: [] },
          agent: 'codex'
        })
      ).toContain(`\`${ORCA_CLI_SHELL_LAUNCHER} bot connectors|list|chats\``)
    }
  })

  it('keeps other agents on the shell launcher and falls back on remote or WSL hosts', async () => {
    withLauncher('/Applications/OrcaCLI/bin/orca')
    const claude = await instructionsFor('claude', {
      executionHostId: 'local',
      wslDistro: null
    })
    expect(claude).not.toContain('/Applications/OrcaCLI/bin/orca')
    if (process.platform !== 'win32') {
      expect(claude).toContain(ORCA_CLI_SHELL_LAUNCHER)
    }
    const locations: { executionHostId: ExecutionHostId; wslDistro: string | null }[] = [
      { executionHostId: 'ssh:build-box', wslDistro: null },
      { executionHostId: 'local', wslDistro: 'Ubuntu' }
    ]
    for (const location of locations) {
      const codex = await instructionsFor('codex', location)
      expect(codex).not.toContain('/Applications/OrcaCLI/bin/orca')
      if (process.platform === 'win32') {
        expect(codex).not.toContain('Run Orca CLI commands as')
      } else {
        expect(codex).toContain(
          `Run Orca CLI commands as \`${ORCA_CLI_SHELL_LAUNCHER}\` (written \`orca\` below).`
        )
      }
    }
  })
})
