import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { withAbsoluteMcpCommands } from '../acp/launch/acp-mcp-server'
import { acpStructuredLaunchPart } from '../acp/launch/acp-structured-launch-resolution'
import { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { NO_LINKED_SKILLS } from '../native-chat/native-chat-skill-roots'
import type { StructuredAgentLaunchBasis } from '../runtime/agent-session/launch/structured-agent-launch-composition'
import { DSH_LAUNCH_SPEC } from './dsh-acp-launch-spec'

const folders: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  folders.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  folders.push(dir)
  return dir
}

const relay = { grant: async () => ({ origin: 'http://127.0.0.1:1', token: 'token' }) }

describe('a dsh chat’s MCP servers', () => {
  it('resolves extensionless absolute Windows MCP commands without altering explicit or missing ones', async () => {
    const dir = tempDir('dsh-mcp-win-abs-')
    const shimBase = join(dir, 'my-mcp')
    writeFileSync(shimBase, '#!/bin/sh\n', { mode: 0o755 })
    writeFileSync(`${shimBase}.cmd`, '@echo off\r\n')
    const explicitCmd = join(dir, 'explicit.exe')
    writeFileSync(`${explicitCmd}.cmd`, '@echo off\r\n')
    const missingAbs = join(dir, 'missing-mcp')

    const servers = [
      { name: 'shim', command: shimBase, args: [], env: [] },
      { name: 'explicit', command: explicitCmd, args: [], env: [] },
      { name: 'missing', command: missingAbs, args: [], env: [] }
    ]

    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const winResolved = await withAbsoluteMcpCommands(servers, { USERPROFILE: dir }, dir)
    expect(winResolved).toEqual([
      { name: 'shim', command: `${shimBase}.cmd`, args: [], env: [] },
      { name: 'explicit', command: explicitCmd, args: [], env: [] },
      { name: 'missing', command: missingAbs, args: [], env: [] }
    ])

    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    const posixResolved = await withAbsoluteMcpCommands(servers, { HOME: dir }, dir)
    expect(posixResolved).toEqual(servers)
  })

  it('resolves relative bot-owned commands from bot home without rebasing host-owned ones', async () => {
    const botHome = tempDir('dsh-mcp-bot-home-')
    const cwd = tempDir('dsh-mcp-worker-cwd-')
    const bin = tempDir('dsh-mcp-child-bin-')
    const script = (path: string): string => {
      writeFileSync(path, '#!/bin/sh\n', { mode: 0o755 })
      return path
    }
    mkdirSync(join(botHome, 'tools'))
    const botLocal = script(join(botHome, 'tools', 'bot-mcp'))
    mkdirSync(join(botHome, 'bot-bin'))
    const botOwnPath = script(join(botHome, 'bot-bin', 'bot-helper'))
    script(join(botHome, 'tools', 'only-in-bot-home'))
    mkdirSync(join(cwd, 'tools'))
    const hostLocal = script(join(cwd, 'tools', 'host-mcp'))
    const childOnPath = script(join(bin, 'child-mcp'))
    const hostEnv = { HOME: cwd, USERPROFILE: cwd, PATH: relative(cwd, bin) }
    const tools = await SessionMcpTools.for(
      relay,
      { bot: { botId: 'scout', folder: botHome }, agent: 'dsh' },
      {
        own: [
          { name: 'bot-local', command: './tools/bot-mcp', args: [] },
          { name: 'bot-own-path', command: 'bot-helper', args: [], env: { PATH: 'bot-bin' } },
          { name: 'bot-child-path', command: 'child-mcp', args: [] }
        ],
        host: {
          folder: tempDir('dsh-mcp-host-list-'),
          servers: [
            { name: 'host-local', command: './tools/host-mcp', args: [] },
            { name: 'host-no-rebase', command: './tools/only-in-bot-home', args: [] }
          ]
        }
      }
    )
    const part = acpStructuredLaunchPart(DSH_LAUNCH_SPEC, {
      savedSession: { hasProviderTurn: async () => false },
      resolveCommand: () => join(bin, 'dsh'),
      resolveLaunchArgs: () => [],
      probeVersion: async () => ({ status: 'supported', version: '0.2.2' }),
      inheritedEnv: {},
      dataDirectory: tempDir('dsh-mcp-bot-state-')
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: acpStructuredLaunchPart reads only accountHome and providerHandleChain on record.
    const record = {
      accountHome: { variable: 'DSH_HOME', path: join(cwd, '.dsh') },
      providerHandleChain: []
    } as never
    const basis: StructuredAgentLaunchBasis = {
      record,
      launchDirectory: async () => cwd,
      baseEnvironment: async () => ({ ...hostEnv }),
      launchEnv: () => ({}),
      environment: async () => ({ ...hostEnv }),
      visuals: async () => null,
      instructions: async () => null,
      toolServers: async () => tools,
      linkedSkills: async () => NO_LINKED_SKILLS,
      ownSkills: async () => [],
      linkedSkillsRefused: () => {},
      commandSettings: () => ({}),
      readOnly: null,
      toolFree: false,
      permissionMode: 'own'
    }

    const { launch } = await part(basis, {
      sessionId: 's-worker',
      workspaceId: 'w-worker',
      hostId: 'local',
      agent: 'dsh',
      providerHandle: null
    })

    expect(launch.mcpServers).toEqual([
      { name: 'bot-local', command: botLocal, args: [], env: [] },
      {
        name: 'bot-own-path',
        command: botOwnPath,
        args: [],
        env: [{ name: 'PATH', value: 'bot-bin' }]
      },
      { name: 'bot-child-path', command: childOnPath, args: [], env: [] },
      { name: 'host-local', command: hostLocal, args: [], env: [] }
    ])
  })
})
