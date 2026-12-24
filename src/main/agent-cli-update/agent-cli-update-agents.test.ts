import { afterEach, describe, expect, it } from 'vitest'
import {
  agentCliManualUpdate,
  type AgentCliUpdateAgent
} from '../../shared/agent-launch/installation/agent-cli-update'
import { agentCliUpdateDefinition } from './agent-cli-update-agents'
import { latestReleaseFor, updatePlan } from './agent-cli-update-plan'
import type { OwnAgentCli } from './agent-cli-own-install'
import { homebrewPathsFor } from './agent-cli-homebrew-install'
import { agentCliUpdateCommand } from './agent-cli-updater-environment'

const SELF_UPDATE = { runnable: true, args: ['update'] } as const
const claude = agentCliUpdateDefinition('claude')
const STABLE_CASK = '/opt/homebrew/Caskroom/claude-code/2.1.326/claude'
const platform = process.platform

afterEach(() => {
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
})

describe('claude update plan', () => {
  it.each([
    [
      '/opt/homebrew/Caskroom/claude-code@latest/2.1.330/claude',
      { runnable: false, command: 'brew upgrade --cask claude-code@latest' }
    ],
    // `claude update` only reports whether a Homebrew install is current.
    [STABLE_CASK, { runnable: false, command: 'brew upgrade --cask claude-code' }],
    // A mise shim on PATH resolves into mise's own keg.
    ['/opt/homebrew/Cellar/mise/2026.11.0/bin/mise', SELF_UPDATE],
    [
      'C:\\Users\\a\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe\\claude.exe',
      { runnable: false, command: 'winget upgrade --id Anthropic.ClaudeCode -e' }
    ]
  ])('%s', (realPath, plan) => {
    expect(claude.plan('2.1.323', realPath)).toEqual(plan)
  })
})

// `codex update` can't detect a WinGet install and exits 1.
it("codex on a WinGet install names WinGet's upgrade", () => {
  expect(
    agentCliUpdateDefinition('codex').plan(
      '0.177.4',
      'C:\\Program Files\\WinGet\\Packages\\OpenAI.Codex_Microsoft.Winget.Source_8wekyb3d8bbwe\\codex-x86_64-pc-windows-msvc.exe'
    )
  ).toEqual({ runnable: false, command: 'winget upgrade --id OpenAI.Codex -e' })
})

describe('claude release source', () => {
  it.each([
    ['/nvm/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe', { kind: 'claude-npm' }],
    [
      'C:\\Users\\a\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe',
      { kind: 'claude-npm' }
    ],
    ['/Users/a/.local/share/claude/versions/2.1.339', { kind: 'claude' }],
    ['C:\\Users\\a\\.local\\bin\\claude.exe', { kind: 'claude' }],
    // A cask install compares with the version its cask serves.
    [STABLE_CASK, { kind: 'homebrew-cask', cask: 'claude-code' }],
    [
      '/opt/homebrew/Caskroom/claude-code@latest/2.1.332/claude',
      { kind: 'homebrew-cask', cask: 'claude-code@latest' }
    ]
  ])('%s', (realPath, source) => {
    expect(claude.latest('2.1.332', realPath)).toEqual(source)
  })
})

describe('codex release source', () => {
  const CODEX_CASK = { kind: 'homebrew-cask', cask: 'codex' }
  const CODEX_GITHUB = { kind: 'github', repo: 'openai/codex', tagPrefix: 'rust-v' }

  it.each([
    // `codex update` runs `brew upgrade --cask codex`, which installs the cask's version.
    ['/opt/homebrew/Caskroom/codex/0.177.4/codex-aarch64-apple-darwin', CODEX_CASK],
    ['/usr/local/Caskroom/codex/0.177.4/codex-x86_64-apple-darwin', CODEX_CASK],
    ['/usr/local/lib/node_modules/@openai/codex/bin/codex.js', CODEX_GITHUB],
    ['/Users/a/.codex/packages/standalone/releases/0.177.4/codex', CODEX_GITHUB],
    // Another manager's keg is not Codex's cask.
    ['/opt/homebrew/Cellar/mise/2026.11.0/bin/mise', CODEX_GITHUB]
  ])('%s', (realPath, source) => {
    expect(agentCliUpdateDefinition('codex').latest('0.177.4', realPath)).toEqual(source)
  })
})

describe('dsh release source', () => {
  const DSH_NPM = { kind: 'npm', package: '@deepseek-ai/dsh' }
  it.each([
    [
      '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh',
      { kind: 'bundled', installed: '0.2.2', release: DSH_NPM }
    ],
    [
      'C:\\Users\\a\\AppData\\Local\\Programs\\DeepSeek Harness\\resources\\runtime\\cli\\bin\\dsh.cmd',
      { kind: 'bundled', installed: '0.2.2', release: DSH_NPM }
    ],
    ['/usr/local/lib/node_modules/@deepseek-ai/dsh/bin/dsh', DSH_NPM]
  ])('%s', (realPath, source) => {
    expect(agentCliUpdateDefinition('dsh').latest('0.2.2', realPath)).toEqual(source)
  })
})

// An install in the agent's own keg is compared with Homebrew; its own update runs only where it drives brew.
describe('Homebrew-owned installs', () => {
  const BREW = '/home/linuxbrew/.linuxbrew'
  const cask = (name: string) => ({ kind: 'homebrew-cask', cask: name })
  const formula = (name: string) => ({ kind: 'homebrew-formula', formula: name })
  const npm = (name: string) => ({ kind: 'npm', package: name })
  const brew = (keg: string) => ({ runnable: false, command: `brew upgrade ${keg}` })
  const UPGRADE = { runnable: true, args: ['upgrade'] }
  const CODEX_CASK = 'Caskroom/codex/0.177.4/bin/codex'
  const KIMI =
    'Cellar/kimi-code/2.10.0/libexec/lib/node_modules/@moonshot-ai/kimi-code/dist/main.mjs'

  it.each([
    ['codex', 'darwin', '0.177.4', `/opt/homebrew/${CODEX_CASK}`, cask('codex'), SELF_UPDATE],
    [
      'codex',
      'darwin',
      '0.177.4',
      `/Users/a/brew/${CODEX_CASK}`,
      cask('codex'),
      brew('--cask codex')
    ],
    ['codex', 'linux', '0.177.4', `${BREW}/${CODEX_CASK}`, cask('codex'), brew('--cask codex')],
    [
      'opencode',
      'linux',
      '2.5.0',
      `${BREW}/Cellar/opencode/2.5.0/bin/opencode`,
      formula('opencode'),
      UPGRADE
    ],
    // The tap's OpenCode 1 shares the keg name and never moves to Homebrew Core's 2.x.
    [
      'opencode',
      'darwin',
      '1.19.5',
      '/opt/homebrew/Cellar/opencode/1.19.5/bin/opencode',
      npm('opencode-ai'),
      UPGRADE
    ],
    ['kimi', 'linux', '2.10.0', `${BREW}/${KIMI}`, formula('kimi-code'), brew('kimi-code')],
    [
      'devin',
      'darwin',
      '3000.1.27',
      '/opt/homebrew/Caskroom/devin-cli/3000.1.27/bin/devin',
      cask('devin-cli'),
      brew('--cask devin-cli')
    ]
  ] as const)('%s on %s, %s at %s', (agent, os, installed, realPath, source, plan) => {
    Object.defineProperty(process, 'platform', { configurable: true, value: os })
    const definition = agentCliUpdateDefinition(agent)
    expect(definition.latest(installed, realPath)).toEqual(source)
    expect(definition.plan(installed, realPath)).toEqual(plan)
  })
})

// A host plan whose command is a bare URL reaches clients as a page to open, not a terminal command.
describe('manual updates clients read from host plans', () => {
  function manual(agent: AgentCliUpdateAgent, installed: string, realPath: string) {
    const plan = agentCliUpdateDefinition(agent).plan(installed, realPath)
    if (plan.runnable) {
      throw new Error('expected a manual plan')
    }
    return agentCliManualUpdate({
      agent,
      installedVersion: installed,
      latestVersion: '99.0.0',
      command: plan.command,
      runnable: false
    })
  }

  const DSH_PAGE = { url: 'https://deepseek-harness.github.io/deepseek-harness/' }

  it.each([
    ['/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/dsh', DSH_PAGE],
    ['C:\\Program Files\\DeepSeek Harness\\Resources\\runtime\\cli\\dsh.exe', DSH_PAGE],
    [
      '/usr/local/lib/node_modules/@deepseek-ai/dsh/bin/dsh',
      { command: 'npm install -g @deepseek-ai/dsh@latest' }
    ]
  ])('dsh at %s', (realPath, expected) => {
    expect(manual('dsh', '0.2.2-rc.1', realPath)).toEqual(expected)
  })

  it.each([
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
    '/Users/a/Applications/Codex.app/Contents/Resources/codex',
    'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1209.5187.0_x64__2p2nqsd0c76g0\\app\\resources\\codex.exe'
  ])(
    'bundled desktop-app codex at %s uses a manual download page, not codex update',
    (realPath) => {
      expect(manual('codex', '0.177.4', realPath)).toEqual({ url: 'https://chatgpt.com/codex' })
    }
  )

  it('Kimi Code names its page where no install line is known', () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    expect(manual('kimi', '1.9.0', 'C:\\kimi\\kimi.exe')).toEqual({
      url: 'https://moonshotai.github.io/kimi-code/'
    })
  })

  it('a command that carries a URL stays a command', () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
    expect(manual('kimi', '1.9.0', '/Users/a/.local/bin/kimi')).toEqual({
      command: 'curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash'
    })
  })
})

describe('hermes update plan', () => {
  const hermes = agentCliUpdateDefinition('hermes')

  it.each([
    [
      '/opt/homebrew/Cellar/hermes-agent/0.22.4_1/bin/hermes',
      'curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash'
    ],
    ['/Users/a/.hermes/hermes-agent/venv/bin/hermes', 'hermes update']
  ])('%s', (realPath, command) => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
    expect(hermes.plan('0.22.4', realPath)).toEqual({ runnable: false, command })
  })
})

describe('cursor and grok unified CLI release sources', () => {
  it.each([
    [
      'cursor',
      '2.0.15',
      '/Users/a/.grok/downloads/agent-host-2.0.15-macos-aarch64',
      { kind: 'grok-unified' }
    ],
    ['cursor', '2.0.15', 'C:\\Users\\a\\.local\\bin\\cursor-agent.exe', { kind: 'grok-unified' }],
    [
      'cursor',
      '0.1.7567',
      '/Users/a/.grok/downloads/agent-host-0.1.7567-linux-x86_64',
      { kind: 'grok-unified' }
    ],
    [
      'cursor',
      '2026.12.04',
      '/Users/a/.local/share/cursor-agent/versions/2026.12.04-3564be9/cursor-agent',
      { kind: 'acp-registry', id: 'cursor' }
    ],
    // Native, npm and unified installs each follow another feed, which only Grok's own check knows.
    [
      'grok',
      '1.0.110',
      '/Users/a/.grok/downloads/grok-macos-aarch64',
      { kind: 'grok-update-check' }
    ],
    ['grok', '1.0.100', 'C:\\Users\\a\\.grok\\bin\\grok.exe', { kind: 'grok-update-check' }],
    // Homebrew's cask is the unified build, and can trail the feed Grok's own check reads.
    [
      'grok',
      '2.0.21',
      '/opt/homebrew/Caskroom/grok-build/2.0.21/agent-host-2.0.21-macos-aarch64',
      { kind: 'homebrew-cask', cask: 'grok-build' }
    ]
  ] as const)('%s %s at %s', (agent, installed, realPath, expected) => {
    expect(agentCliUpdateDefinition(agent).latest(installed, realPath)).toMatchObject(expected)
  })

  // `grok update` changes nothing on these installs.
  it.each([
    [
      '/opt/homebrew/Caskroom/grok-build/2.0.21/agent-host-2.0.21-macos-aarch64',
      { runnable: false, command: 'brew upgrade --cask grok-build' }
    ],
    [
      'C:\\Users\\a\\AppData\\Local\\Microsoft\\WinGet\\Packages\\xAI.GrokBuild_Microsoft.Winget.Source_8wekyb3d8bbwe\\grok.exe',
      { runnable: false, command: 'winget upgrade --id xAI.GrokBuild -e' }
    ],
    ['/Users/a/.grok/downloads/grok-macos-aarch64', SELF_UPDATE]
  ])('grok at %s updates through its owner', (realPath, plan) => {
    expect(agentCliUpdateDefinition('grok').plan('1.0.110', realPath)).toEqual(plan)
  })

  it('strips calendar commit hashes while preserving unified semver prereleases', () => {
    const parse = agentCliUpdateDefinition('cursor').parseVersion!
    expect(parse('2026.12.04-3564be9')).toBe('2026.12.04')
    expect(parse('grok 2.0.15 (f5c6f2a85b5a, public 1.0.106) [unified]')).toBe('2.0.15')
    expect(parse('grok 2.0.18-alpha.1 (abc123, public 1.0.106) [unified]')).toBe('2.0.18-alpha.1')
  })
})

// An install this account can't write is explained, not offered; another tool's command still applies.
describe('installs this account cannot write', () => {
  const found = (realPath: string, command = 'cli'): OwnAgentCli => ({
    program: '/usr/bin/cli',
    realPath,
    env: {},
    command,
    version: { prefixArgs: [], env: {} },
    unwritableDirectory: '/usr/lib/cli'
  })
  const EXPLAINED = { runnable: false, message: expect.stringContaining('/usr/lib/cli') }

  it.each([
    ['codex', '/usr/bin/codex', EXPLAINED],
    // npm, and the CLI's own command run by hand, can't write there either.
    ['aug', '/usr/lib/node_modules/@augmentcode/auggie/augment.mjs', EXPLAINED],
    ['devin', '/usr/bin/devin', EXPLAINED],
    // Copilot runs the newest copy its updater writes to the user's cache.
    ['copilot', '/usr/bin/copilot', SELF_UPDATE],
    // A launcher that runs a copy kept in the user's home needs no write access to its own folder.
    ['qwen-code', '/usr/local/bin/qwen', SELF_UPDATE],
    ['hermes', '/usr/local/bin/hermes', { runnable: false, command: 'hermes update' }]
  ] as const)('%s at %s', (agent, realPath, plan) => {
    expect(updatePlan(agent, found(realPath, agent), '1.0.0')).toMatchObject(plan)
  })

  // A system package is compared with, and updated through, its package manager, when it is the CLI's own.
  it('follows the package manager for a system package', async () => {
    const managedPackage = {
      installedVersion: '2.1.332',
      candidateVersion: async () => '2.1.345',
      upgradeCommand: 'sudo dnf upgrade --refresh claude-code'
    }
    const cli = { ...found('/usr/bin/claude', 'claude'), managedPackage }
    expect(updatePlan('claude', cli, '2.1.332')).toEqual({
      runnable: false,
      command: 'sudo dnf upgrade --refresh claude-code'
    })
    expect(await latestReleaseFor('claude', cli, '2.1.332')).toBe('2.1.345')
    // snapd owns every snap's launcher and has its own version.
    const snap = { ...cli, managedPackage: { ...managedPackage, installedVersion: '2.68.3' } }
    expect(updatePlan('claude', snap, '2.1.332')).toMatchObject(EXPLAINED)
    // An installer would add a second copy beside an old package, but Kimi Code's replaces Kimi CLI.
    const old = { ...managedPackage, installedVersion: '0.12.0' }
    for (const agent of ['codex', 'qwen-code'] as const) {
      const cli = { ...found(`/usr/bin/${agent}`, agent), managedPackage: old }
      expect(updatePlan(agent, cli, '0.12.0')).toMatchObject({ command: old.upgradeCommand })
    }
    const kimi = { ...found('/usr/bin/kimi', 'kimi'), managedPackage: old }
    expect(updatePlan('kimi', kimi, '0.12.0')).not.toMatchObject({ command: old.upgradeCommand })
  })
})

// Orca runs the keg's own `brew upgrade` only when the account can run that brew; otherwise it's shown.
describe('Homebrew installs this account can upgrade', () => {
  const kegCli = (agent: string, realPath: string, homebrew?: string): OwnAgentCli => ({
    program: `/opt/homebrew/bin/${agent}`,
    realPath,
    env: {},
    command: agent,
    version: { prefixArgs: [], env: {} },
    ...(homebrew ? { homebrew } : {})
  })
  const BREW = '/opt/homebrew/bin/brew'

  it.each([
    [
      'claude',
      `/opt/homebrew/Caskroom/claude-code@latest/2.1.330/claude`,
      BREW,
      ['upgrade', '--cask', 'claude-code@latest']
    ],
    [
      'kimi',
      '/home/linuxbrew/.linuxbrew/Cellar/kimi-code/2.10.0/bin/kimi',
      '/home/linuxbrew/.linuxbrew/bin/brew',
      ['upgrade', 'kimi-code']
    ]
  ] as const)('%s at %s runs brew', (agent, realPath, brew, args) => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    const plan = updatePlan(agent, kegCli(agent, realPath, brew), '1.0.0')
    expect(plan).toEqual({ runnable: true, program: brew, args })
    expect(agentCliUpdateCommand(kegCli(agent, realPath, brew), plan)).toBe(
      `brew ${args.join(' ')}`
    )
  })

  it.each([
    // Another account's brew: the command is shown.
    [
      'claude',
      '/opt/homebrew/Caskroom/claude-code/2.1.326/claude',
      undefined,
      { runnable: false, command: 'brew upgrade --cask claude-code' }
    ],
    // Hermes' keg no longer updates; its installer is shown.
    ['hermes', '/opt/homebrew/Cellar/hermes-agent/0.22.4_1/bin/hermes', BREW, { runnable: false }],
    // A mise shim resolves into mise's keg and keeps the CLI's own update.
    ['claude', '/opt/homebrew/Cellar/mise/2026.11.0/bin/mise', BREW, SELF_UPDATE]
  ] as const)('%s at %s', (agent, realPath, brew, expected) => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
    expect(updatePlan(agent, kegCli(agent, realPath, brew), '2.1.326')).toMatchObject(expected)
  })

  it.each([
    [
      '/opt/homebrew/Caskroom/codex/0.177.4/codex',
      '/opt/homebrew/bin/brew',
      '/opt/homebrew/Caskroom/codex'
    ],
    [
      '/usr/local/Cellar/qwen-code/0.20.1/libexec/bin/qwen',
      '/usr/local/bin/brew',
      '/usr/local/Cellar/qwen-code'
    ],
    ['/Users/a/.local/bin/claude', null, null]
  ])('brew of %s', (realPath, brew, kegFolder) => {
    expect(homebrewPathsFor(realPath)).toEqual(brew && { brew, kegFolder })
  })
})
