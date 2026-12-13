import { afterEach, describe, expect, it } from 'vitest'
import {
  agentCliManualUpdate,
  type AgentCliUpdateAgent
} from '../../shared/agent-launch/installation/agent-cli-update'
import { agentCliUpdateDefinition, updaterDownloadsSilently } from './agent-cli-update-agents'

const SELF_UPDATE = { runnable: true, args: ['update'] }
const claude = agentCliUpdateDefinition('claude')
const STABLE_CASK = '/opt/homebrew/Caskroom/claude-code/2.1.326/claude'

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
      { runnable: false, command: 'winget upgrade Anthropic.ClaudeCode' }
    ]
  ])('%s', (realPath, plan) => {
    expect(claude.plan('2.1.323', realPath)).toEqual(plan)
  })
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

// A host plan whose command is a bare URL reaches clients as a page to open, not a terminal command.
describe('manual updates clients read from host plans', () => {
  const platform = process.platform
  afterEach(() => {
    Object.defineProperty(process, 'platform', { configurable: true, value: platform })
  })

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
    [
      'grok',
      '2.0.15',
      '/Users/a/.grok/downloads/agent-host-2.0.15-macos-aarch64',
      { kind: 'grok-unified' }
    ],
    [
      'grok',
      '2.0.15',
      'C:\\Users\\a\\.grok\\bin\\grok.exe',
      { kind: 'grok-unified', fallbackNpm: '@xai-official/grok' }
    ],
    ['grok', '1.0.106', '/Users/a/.grok/bin/grok', { kind: 'npm', package: '@xai-official/grok' }],
    [
      'grok',
      '2.0.0',
      '/usr/local/lib/node_modules/@xai-official/grok/bin/grok',
      { kind: 'npm', package: '@xai-official/grok' }
    ],
    [
      'grok',
      '2.0.0',
      '/opt/homebrew/bin/grok',
      { kind: 'grok-unified', fallbackNpm: '@xai-official/grok' }
    ]
  ] as const)('%s %s at %s', (agent, installed, realPath, expected) => {
    expect(agentCliUpdateDefinition(agent).latest(installed, realPath)).toMatchObject(expected)
  })

  it('strips calendar commit hashes while preserving unified semver prereleases', () => {
    const parse = agentCliUpdateDefinition('cursor').parseVersion!
    expect(parse('2026.12.04-3564be9')).toBe('2026.12.04')
    expect(parse('grok 2.0.15 (f5c6f2a85b5a, public 1.0.106) [unified]')).toBe('2.0.15')
    expect(parse('grok 2.0.18-alpha.1 (abc123, public 1.0.106) [unified]')).toBe('2.0.18-alpha.1')
  })
})

describe('updaterDownloadsSilently', () => {
  it.each([
    ['codex', 'C:\\Users\\a\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe', true],
    ['codex', '/opt/homebrew/Cellar/codex/0.177.4/bin/codex', true],
    ['antigravity', 'C:\\Users\\a\\AppData\\Local\\agy\\bin\\agy.exe', true],
    ['goose', '/Users/a/.local/bin/goose', true],
    ['qwen-code', '/Users/a/.qwen/bin/qwen', true],
    ['claude', '/usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js', true],
    // #55705 keeps the idle stop for native claude.
    ['claude', '/Users/a/.local/share/claude/versions/2.1.339/claude', false]
  ] as const)('%s at %s -> %s', (agent, realPath, expected) => {
    expect(updaterDownloadsSilently(agent, realPath)).toBe(expected)
  })
})
