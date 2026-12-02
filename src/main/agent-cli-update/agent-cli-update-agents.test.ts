import { describe, expect, it } from 'vitest'
import {
  agentCliUpdateDefinition,
  planForNpmGlobalInstall,
  type AgentCliUpdatePlan
} from './agent-cli-update-agents'

const SELF_UPDATE: AgentCliUpdatePlan = { runnable: true, args: ['update'] }

describe('npm global update plan', () => {
  it('offers a manual command when the npm global install directory is not writable', () => {
    expect(
      planForNpmGlobalInstall(SELF_UPDATE, { packageName: '@openai/codex', writable: false })
    ).toEqual({ runnable: false, command: 'sudo npm install -g @openai/codex@latest' })
  })

  it('raises an already-manual npm line for the same package to the same command', () => {
    expect(
      planForNpmGlobalInstall(
        { runnable: false, command: 'npm install -g @openai/codex@latest' },
        { packageName: '@openai/codex', writable: false }
      )
    ).toEqual({ runnable: false, command: 'sudo npm install -g @openai/codex@latest' })
  })

  it('keeps self-update for a writable npm global install', () => {
    expect(
      planForNpmGlobalInstall(SELF_UPDATE, { packageName: '@xai-official/grok', writable: true })
    ).toEqual(SELF_UPDATE)
  })

  it('keeps a plan that already names a command for the user', () => {
    expect(
      planForNpmGlobalInstall(
        { runnable: false, command: 'hermes update' },
        { packageName: 'hermes', writable: false }
      )
    ).toEqual({ runnable: false, command: 'hermes update' })
  })
})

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
