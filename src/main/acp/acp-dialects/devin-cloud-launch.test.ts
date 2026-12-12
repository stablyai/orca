import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DEVIN_LAUNCH_SPEC,
  devinSpecForUserArgs,
  resolveDevinUserLaunchArgs
} from '../../devin/devin-acp-launch-spec'
import { SessionMcpTools } from '../../mcp-servers/session-mcp-tools'
import { NO_LINKED_SKILLS } from '../../native-chat/native-chat-skill-roots'
import type { StructuredAgentLaunchBasis } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import { acpStructuredLaunchPart } from '../launch/acp-structured-launch-resolution'
import { acpLaunchPermission } from '../launch/acp-launch-permission-modes'

describe('Devin cloud launch option', () => {
  it('is off by default: the launch line is local and in-process', () => {
    expect(DEVIN_LAUNCH_SPEC.args({ fullAccess: false, pluginDirs: [] })).toEqual([
      'acp',
      '--process-model',
      'in-process'
    ])
    expect(DEVIN_LAUNCH_SPEC.userLaunchArgs?.([], {})).toEqual([])
  })

  it('forwards only --cloud from the agent default args, which lands after `acp`', () => {
    const user = DEVIN_LAUNCH_SPEC.userLaunchArgs?.(
      ['--cloud', '--process-model', 'daemon', '-r'],
      {}
    )
    expect(user).toEqual(['--cloud'])
    const line = [...DEVIN_LAUNCH_SPEC.args({ fullAccess: false, pluginDirs: [] }), ...(user ?? [])]
    expect(line.indexOf('--cloud')).toBeGreaterThan(line.indexOf('acp'))
  })

  it('drops other flags and does not match lookalikes', () => {
    expect(resolveDevinUserLaunchArgs(['--cloud-x', '--permission-mode', 'bypass'])).toEqual([])
  })
})

describe('Devin cloud launch spec', () => {
  it('keeps the permission selector locally and drops it for --cloud', () => {
    expect(devinSpecForUserArgs(DEVIN_LAUNCH_SPEC, [])).toBe(DEVIN_LAUNCH_SPEC)
    expect(DEVIN_LAUNCH_SPEC.permissionModeConfig?.values.ask).toBe('ask')
    const cloud = devinSpecForUserArgs(DEVIN_LAUNCH_SPEC, ['--cloud'])
    expect(cloud.permissionModeConfig).toBeUndefined()
    expect(cloud.agent).toBe('devin')
    // acpLaunchPermission reports no modes, so no `mode` write is made at session open.
    expect(acpLaunchPermission(cloud, false, 'ask').permissionModes).toBeUndefined()
    expect(acpLaunchPermission(DEVIN_LAUNCH_SPEC, false, 'ask').permissionModes?.ask).toBe('ask')
  })

  it('resolves a launch from saved Default args with the cloud flag and no mode selector', async () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'devin-cloud-state-'))
    const home = mkdtempSync(join(tmpdir(), 'devin-cloud-home-'))
    try {
      const resolve = async (launchArgs: string[]) => {
        const part = acpStructuredLaunchPart(DEVIN_LAUNCH_SPEC, {
          savedSession: { hasProviderTurn: async () => false },
          resolveCommand: () => '/usr/local/bin/devin',
          resolveLaunchArgs: () => launchArgs,
          probeVersion: async () => ({ status: 'supported', version: '3000.14.30821' }),
          dataDirectory: stateDir
        })
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch reads only accountHome and providerHandleChain on record.
        const record = {
          accountHome: { variable: 'XDG_DATA_HOME', path: join(home, '.local', 'share') },
          providerHandleChain: []
        } as never
        const env = { HOME: home, USERPROFILE: home, PATH: '' }
        const basis: StructuredAgentLaunchBasis = {
          record,
          launchDirectory: async () => home,
          baseEnvironment: async () => ({ ...env }),
          launchEnv: () => ({}),
          environment: async () => ({ ...env }),
          visuals: async () => null,
          instructions: async () => null,
          toolServers: async () => SessionMcpTools.none,
          linkedSkills: async () => NO_LINKED_SKILLS,
          ownSkills: async () => [],
          linkedSkillsRefused: () => {},
          commandSettings: () => ({}),
          readOnly: null,
          toolFree: false,
          permissionMode: 'ask'
        }
        const identity = {
          sessionId: 's1',
          workspaceId: 'w1',
          hostId: 'local',
          agent: 'devin' as const,
          providerHandle: null
        }
        return (await part(basis, identity)).launch
      }
      const local = await resolve([])
      expect(local.args).toEqual(['acp', '--process-model', 'in-process'])
      expect(local.spec.permissionModeConfig).toBeDefined()
      const cloud = await resolve(['--cloud', '--yolo'])
      expect(cloud.args).toEqual(['acp', '--process-model', 'in-process', '--cloud'])
      expect(cloud.spec.permissionModeConfig).toBeUndefined()
    } finally {
      rmSync(stateDir, { recursive: true, force: true })
      rmSync(home, { recursive: true, force: true })
    }
  })
})
