import { readFileSync, statSync } from 'node:fs'
import { mkdir, rm, mkdtemp } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'
import { REGISTERED_STRUCTURED_AGENTS } from '../agent-launch/agent-launch-support-place'
import { isNativeChatAgent } from '../../shared/agent-launch/permissions/agent-chat-permission-support'
import { structuredAgentRuntimeMetadata } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'
import {
  agentSessionSetupFor,
  agentSessionSignInCommand
} from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { TRAE_LAUNCH_SPEC, traeInstallDirectories } from './trae-acp-launch-spec'
import { placeTraeOpeningRule } from './trae-opening-rule'
import { MINIMAX_CODE_LAUNCH_SPEC } from '../minimax-code/minimax-code-acp-launch-spec'

describe('TRAE_LAUNCH_SPEC', () => {
  it('registers trae as a structured ACP chat agent', () => {
    expect(acpLaunchSpecFor('trae')).toBe(TRAE_LAUNCH_SPEC)
    expect(REGISTERED_STRUCTURED_AGENTS).toContain('trae')
    expect(structuredAgentRuntimeMetadata('trae')?.definition.agent).toBe('trae')
    expect(isNativeChatAgent('trae')).toBe(true)
    expect(agentSessionSetupFor('trae')?.loginCommand).toEqual(['traecli', 'login'])
    expect(agentSessionSignInCommand('trae', { remote: false })).toBe('traecli login')
  })

  it('launches the ACP stdio server and adds --yolo only for full access', () => {
    expect(TRAE_LAUNCH_SPEC.args({ fullAccess: false, pluginDirs: [] })).toEqual(['acp', 'serve'])
    expect(TRAE_LAUNCH_SPEC.args({ fullAccess: true, pluginDirs: [] })).toEqual([
      'acp',
      'serve',
      '--yolo'
    ])
  })

  it('resolves CLI install directories by platform and TRAECLI_HOME', () => {
    expect(traeInstallDirectories('C:\\Users\\u', 'win32', {})).toEqual([
      join('C:\\Users\\u', 'AppData', 'Local', 'Programs', 'TraeCLI', 'bin'),
      join('C:\\Users\\u', 'AppData', 'Local', 'TraeCLI', 'current')
    ])
    expect(traeInstallDirectories('/home/u', 'linux', { TRAECLI_HOME: '/custom/trae' })).toEqual([
      '/custom/trae',
      join('/home/u', '.local', 'bin'),
      join('/home/u', '.trae', 'bin')
    ])
  })

  it('writes an always-applied .trae rule for the session and removes it afterwards', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'trae-opening-rule-'))
    try {
      await mkdir(join(cwd, '.trae', 'rules', 'user.md'), { recursive: true })
      const release = await placeTraeOpeningRule(cwd, 'follow the Orca instructions')
      const rules = await import('node:fs/promises').then((fs) =>
        fs.readdir(join(cwd, '.trae', 'rules'))
      )
      const rule = rules.find((name) => name.startsWith('orca-standing-instructions-'))
      expect(rule).toBeDefined()
      expect(readFileSync(join(cwd, '.trae', 'rules', rule!), 'utf8')).toBe(
        '---\nalwaysApply: true\n---\nfollow the Orca instructions\n'
      )
      await release()
      expect(statSync(join(cwd, '.trae', 'rules', 'user.md')).isDirectory()).toBe(true)
      expect(() => statSync(join(cwd, '.trae', 'rules', rule!))).toThrow()
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  })
})

describe('MINIMAX_CODE_LAUNCH_SPEC', () => {
  it('registers minimax-code as a structured ACP chat agent', () => {
    expect(acpLaunchSpecFor('minimax-code')).toBe(MINIMAX_CODE_LAUNCH_SPEC)
    expect(REGISTERED_STRUCTURED_AGENTS).toContain('minimax-code')
    expect(structuredAgentRuntimeMetadata('minimax-code')?.definition.agent).toBe('minimax-code')
    expect(isNativeChatAgent('minimax-code')).toBe(true)
    expect(agentSessionSetupFor('minimax-code')?.loginCommand).toEqual(['mcode', 'login'])
  })

  it('launches mcode acp and pins MINIMAX_DATA_DIR to its account home', async () => {
    expect(MINIMAX_CODE_LAUNCH_SPEC.args({ fullAccess: false, pluginDirs: [] })).toEqual(['acp'])
    const home = await MINIMAX_CODE_LAUNCH_SPEC.account.resolve({
      launchEnv: {},
      stateDirectory: '/state'
    })
    expect(MINIMAX_CODE_LAUNCH_SPEC.account.environment(home, {})).toEqual({
      MINIMAX_DATA_DIR: join(homedir(), '.minimax')
    })
  })

  it('recognizes its session resume argv', () => {
    expect(
      MINIMAX_CODE_LAUNCH_SPEC.sessionHistory.parseResumeArgs(['--session', 'mvs_abc'])
    ).toEqual({ target: 'mvs_abc' })
    expect(MINIMAX_CODE_LAUNCH_SPEC.sessionHistory.parseResumeArgs(['--continue'])).toEqual({
      target: null
    })
  })
})
