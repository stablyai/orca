import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'
import { REGISTERED_STRUCTURED_AGENTS } from '../agent-launch/agent-launch-support-place'
import { structuredAgentRuntimeMetadata } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'
import {
  agentSessionInstallCommand,
  agentSessionSetupFor,
  agentSessionSignInCommand
} from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  agentChatPermissionModes,
  isNativeChatAgent
} from '../../shared/agent-launch/permissions/agent-chat-permission-support'
import { QODER_LAUNCH_SPEC, qoderInstallDirectories } from './qoder-acp-launch-spec'

describe('QODER_LAUNCH_SPEC', () => {
  it('registers qoder as a structured ACP chat agent', () => {
    expect(acpLaunchSpecFor('qoder')).toBe(QODER_LAUNCH_SPEC)
    expect(REGISTERED_STRUCTURED_AGENTS).toContain('qoder')
    expect(structuredAgentRuntimeMetadata('qoder')?.definition.agent).toBe('qoder')
    expect(isNativeChatAgent('qoder')).toBe(true)
    expect(agentChatPermissionModes('qoder')?.modes).toEqual(['ask', 'full-access'])
    expect(QODER_LAUNCH_SPEC.command).toBe('qodercli')
    expect(QODER_LAUNCH_SPEC.args({ fullAccess: false, pluginDirs: [] })).toEqual(['--acp'])
    // The CLI lists display names only; a session lists the chat select's own ids, labels and efforts.
    expect(QODER_LAUNCH_SPEC.modelDiscovery.kind).toBe('session')
    expect(QODER_LAUNCH_SPEC.modelDiscovery).toMatchObject({ inPrivateFolder: true })
    // Its Reasoning Effort menu is per model, so every model is probed for its own choices.
    expect(QODER_LAUNCH_SPEC.dialect.probesModelEfforts).toBe('eager')
  })

  it('uses cross-platform install directories, QODER_CONFIG_DIR config files, and sign-in/install commands', () => {
    expect(qoderInstallDirectories('/home/u', 'linux')).toEqual([
      '/home/u/.local/bin',
      '/home/u/.qoder/bin',
      '/home/u/.qoder/entry'
    ])
    expect(qoderInstallDirectories('C:\\Users\\u', 'win32')).toEqual([
      'C:\\Users\\u\\.qoder\\bin\\qodercli',
      'C:\\Users\\u\\.qoder\\bin',
      'C:\\Users\\u\\.qoder\\entry'
    ])

    expect(
      QODER_LAUNCH_SPEC.modelConfigFiles?.({
        env: {},
        homePath: '/home/u',
        directory: '/work'
      })
    ).toEqual([join('/home/u', '.qoder', 'settings.json')])
    expect(
      QODER_LAUNCH_SPEC.modelConfigFiles?.({
        env: { QODER_CONFIG_DIR: '/custom/qoder' },
        homePath: '/home/u',
        directory: '/work'
      })
    ).toEqual([join('/custom/qoder', 'settings.json')])

    expect(agentSessionSetupFor('qoder')?.loginCommand).toEqual(['qodercli'])
    expect(QODER_LAUNCH_SPEC.loginCommand).toEqual(['qodercli'])
    expect(agentSessionSignInCommand('qoder', { remote: false })).toBe('qodercli')
    expect(agentSessionInstallCommand('qoder', 'linux')).toBe(
      'curl -fsSL https://qoder.com/install | bash'
    )
    expect(agentSessionInstallCommand('qoder', 'win32')).toContain('https://qoder.com/install.ps1')
  })

  it('forwards only --context-window from user launch arguments', () => {
    expect(
      QODER_LAUNCH_SPEC.userLaunchArgs?.(
        ['--dangerously-skip-permissions', '--context-window', '1000000', '--model', 'dfmodel'],
        {},
        '/work'
      )
    ).toEqual(['--context-window', '1000000'])
    expect(
      QODER_LAUNCH_SPEC.userLaunchArgs?.(['--context-window=1000000', '--yolo'], {}, '/work')
    ).toEqual(['--context-window', '1000000'])
    expect(
      QODER_LAUNCH_SPEC.userLaunchArgs?.(
        ['--context-window', '--dangerously-skip-permissions', '--context-window='],
        {},
        '/work'
      )
    ).toEqual([])
    expect(
      QODER_LAUNCH_SPEC.userLaunchArgs?.(
        ['--context-window=--invalid-option', '--context-window=0', '--context-window=1m'],
        {},
        '/work'
      )
    ).toEqual([])
  })
})
