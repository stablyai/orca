import { afterEach, describe, expect, it } from 'vitest'
import {
  agentCliManualUpdate,
  type AgentCliUpdateAgent
} from '../../shared/agent-launch/installation/agent-cli-update'
import { agentCliUpdateDefinition } from './agent-cli-update-agents'

const SELF_UPDATE = { runnable: true, args: ['update'] }

describe('claude update plan', () => {
  it.each([
    [
      '/opt/homebrew/Caskroom/claude-code@latest/2.1.330/claude',
      { runnable: false, command: 'brew upgrade --cask claude-code@latest' }
    ],
    // The stable cask lags the latest channel Orca compares against.
    ['/opt/homebrew/Caskroom/claude-code/2.1.323/claude', SELF_UPDATE],
    // A mise shim on PATH resolves into mise's own keg.
    ['/opt/homebrew/Cellar/mise/2026.11.0/bin/mise', SELF_UPDATE],
    [
      'C:\\Users\\a\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe\\claude.exe',
      { runnable: false, command: 'winget upgrade Anthropic.ClaudeCode' }
    ]
  ])('%s', (realPath, plan) => {
    expect(agentCliUpdateDefinition('claude').plan('2.1.323', realPath)).toEqual(plan)
  })
})

describe('claude release source', () => {
  it.each([
    ['/nvm/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe', 'claude-npm'],
    [
      'C:\\Users\\a\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe',
      'claude-npm'
    ],
    ['/Users/a/.local/share/claude/versions/2.1.339', 'claude'],
    ['C:\\Users\\a\\.local\\bin\\claude.exe', 'claude']
  ])('%s', (realPath, kind) => {
    expect(agentCliUpdateDefinition('claude').latest('2.1.332', realPath)).toEqual({ kind })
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
