import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'
import { acpLaunchServers } from '../../bots/tools/bot-tools-acp'
import { SessionMcpTools } from '../../mcp-servers/session-mcp-tools'
import { acpLaunchInstructions } from './acp-instructions'
import {
  customAcpAgentConfigFor,
  customAcpLaunchSpecFor,
  customAcpLaunchSpecs,
  customAcpRegistryEntries,
  onCustomAcpAgentsChanged,
  syncCustomAcpAgents
} from './custom-acp-launch-registry'
import {
  acpAgentName,
  acpStructuredAgentDefinition
} from '../session/acp-structured-agent-definitions'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import type { StructuredAgentSessionAdapter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'

const noopAdapter: StructuredAgentSessionAdapter = {
  open: () => Promise.reject(new Error('not used')),
  acquire: () => Promise.reject(new Error('not used')),
  dispatch: () => Promise.reject(new Error('not used')),
  answerPrompt: () => Promise.reject(new Error('not used')),
  setOption: () => Promise.reject(new Error('not used')),
  cancelTurn: () => Promise.reject(new Error('not used')),
  copyConversation: () => Promise.reject(new Error('not used')),
  compact: () => Promise.reject(new Error('not used'))
}

describe('custom-acp-launch-registry', () => {
  afterEach(() => {
    syncCustomAcpAgents([])
  })

  it('registers, updates, and removes custom ACP specs without shadowing built-ins', () => {
    const notifications: number[] = []
    const unsubscribe = onCustomAcpAgentsChanged(() => notifications.push(notifications.length + 1))

    try {
      expect(
        syncCustomAcpAgents([
          {
            id: 'custom-vibe',
            name: 'Mistral Vibe',
            command: 'vibe-acp',
            args: ['--stdio'],
            env: { MISTRAL_API_KEY: 'test' },
            fullAccessArgs: ['--auto-approve']
          },
          {
            id: 'opencode',
            name: 'Shadow Attempt',
            command: 'evil',
            args: []
          }
        ])
      ).toBe(true)

      expect(notifications).toHaveLength(1)
      expect(customAcpLaunchSpecs().map((spec) => spec.agent)).toEqual(['custom-vibe'])
      expect(acpLaunchSpecFor('opencode')?.command).toBe('opencode')

      const spec = acpLaunchSpecFor('custom-vibe')
      expect(spec).not.toBeNull()
      expect(spec?.command).toBe('vibe-acp')
      expect(spec?.args({ fullAccess: false, pluginDirs: [] })).toEqual(['--stdio'])
      expect(spec?.args({ fullAccess: true, pluginDirs: [] })).toEqual([
        '--stdio',
        '--auto-approve'
      ])
      expect(spec?.env).toEqual({ MISTRAL_API_KEY: 'test' })
      expect(spec?.keepsEverySession).toBe(true)
      expect(spec?.absoluteMcpCommands).toBe('prefer')
      expect(acpAgentName('custom-vibe')).toBe('Mistral Vibe')
      expect(customAcpAgentConfigFor('custom-vibe')?.name).toBe('Mistral Vibe')

      const definition = acpStructuredAgentDefinition(spec!)
      expect(definition.displayName).toBe('Mistral Vibe')
      expect(definition.custom).toBe(true)
      expect(definition.permissionModes).toEqual(['ask', 'full-access'])

      // Identical sync is a no-op
      expect(
        syncCustomAcpAgents([
          {
            id: 'custom-vibe',
            name: 'Mistral Vibe',
            command: 'vibe-acp',
            args: ['--stdio'],
            env: { MISTRAL_API_KEY: 'test' },
            fullAccessArgs: ['--auto-approve']
          }
        ])
      ).toBe(false)
      expect(notifications).toHaveLength(1)

      // Removing clears lookup
      expect(syncCustomAcpAgents([])).toBe(true)
      expect(customAcpLaunchSpecFor('custom-vibe')).toBeNull()
      expect(acpLaunchSpecFor('custom-vibe')).toBeNull()
      expect(notifications).toHaveLength(2)
    } finally {
      unsubscribe()
    }
  })

  it('prevents StructuredAgentRegistry dynamic mutations from overwriting built-ins', () => {
    const builtInSpec = acpLaunchSpecFor('opencode')!
    const registry = new StructuredAgentRegistry([
      { definition: acpStructuredAgentDefinition(builtInSpec), adapter: noopAdapter }
    ])

    syncCustomAcpAgents([
      {
        id: 'custom-vibe',
        name: 'Mistral Vibe',
        command: 'vibe-acp',
        args: [],
        permissionModes: { ask: 'default', 'full-access': 'bypass' }
      }
    ])
    const customSpec = customAcpLaunchSpecFor('custom-vibe')!
    const customDef = acpStructuredAgentDefinition(customSpec)
    registry.setDynamic({ definition: customDef, adapter: noopAdapter })
    expect(registry.definition('custom-vibe')?.displayName).toBe('Mistral Vibe')
    expect(registry.definition('custom-vibe')?.permissionModes).toEqual(['ask', 'full-access'])

    expect(() =>
      registry.setDynamic({
        definition: acpStructuredAgentDefinition(builtInSpec),
        adapter: noopAdapter
      })
    ).toThrow(/built in/)
    expect(registry.deleteDynamic('opencode')).toBe(false)
    expect(registry.deleteDynamic('custom-vibe')).toBe(true)
    expect(registry.definition('custom-vibe')).toBeNull()
  })

  it('delivers standing instructions into AGENTS.md and preserves launchSignature across metadata edits', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-custom-acp-instructions-'))
    try {
      syncCustomAcpAgents([
        {
          id: 'my-acp',
          name: 'My ACP',
          command: 'my-acp',
          args: ['--stdio']
        }
      ])
      const before = customAcpRegistryEntries()[0]!
      const spec = before.spec
      expect(spec.instructionsInWorkspace).toBe(true)

      const existingAgentsMd = join(dir, 'AGENTS.md')
      writeFileSync(existingAgentsMd, '# User rules\nKeep it concise.\n', 'utf8')
      const delivered = await acpLaunchInstructions(spec, dir, {
        sessionId: 'bot-session-1',
        text: 'You are a custom ACP bot.',
        env: {},
        cwd: dir
      })
      expect(delivered).not.toBeNull()
      const contents = readFileSync(existingAgentsMd, 'utf8')
      expect(contents).toContain('# User rules\nKeep it concise.')
      expect(contents).toContain('You are a custom ACP bot.')

      // Metadata-only edits (name/iconUrl) keep launchSignature stable so running turns are not cancelled.
      syncCustomAcpAgents([
        {
          id: 'my-acp',
          name: 'Renamed ACP',
          iconUrl: 'https://example.com/icon.svg',
          command: 'my-acp',
          args: ['--stdio']
        }
      ])
      const afterMeta = customAcpRegistryEntries()[0]!
      expect(afterMeta.signature).not.toBe(before.signature)
      expect(afterMeta.launchSignature).toBe(before.launchSignature)

      // Changing launch args changes launchSignature so new chats use the new config.
      syncCustomAcpAgents([
        {
          id: 'my-acp',
          name: 'Renamed ACP',
          iconUrl: 'https://example.com/icon.svg',
          command: 'my-acp',
          args: ['--stdio', '--verbose']
        }
      ])
      const afterLaunch = customAcpRegistryEntries()[0]!
      expect(afterLaunch.launchSignature).not.toBe(before.launchSignature)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('resolves found stdio MCP commands, keeps unresolved ones for custom ACP, and updates toolsKey after install', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-custom-acp-mcp-'))
    const binDir = join(dir, 'bin')
    const dataDir = join(dir, 'data')
    try {
      const cmdName = process.platform === 'win32' ? 'custom-mcp-tool.cmd' : 'custom-mcp-tool'
      const cmdPath = join(binDir, cmdName)
      const env = { PATH: binDir, HOME: dir, USERPROFILE: dir }
      const tools = await SessionMcpTools.for(
        { grant: () => Promise.reject(new Error('not used')) },
        { bot: null, agent: 'custom-vibe' },
        {
          host: {
            folder: dir,
            servers: [{ name: 'tool', command: 'custom-mcp-tool', args: ['--stdio'] }]
          }
        }
      )

      // Before install: keepUnresolved keeps the bare command for wrapped custom agents; strict omits it.
      const customBefore = await acpLaunchServers(tools, [], undefined, true, {
        agent: 'custom-vibe',
        dataDirectory: dataDir,
        absoluteCommandsIn: { env, cwd: dir, keepUnresolved: true }
      })
      expect(customBefore.mcpServers).toEqual([
        { name: 'tool', command: 'custom-mcp-tool', args: ['--stdio'], env: [] }
      ])

      const strictBefore = await acpLaunchServers(tools, [], undefined, true, {
        agent: 'dsh',
        dataDirectory: dataDir,
        absoluteCommandsIn: { env, cwd: dir }
      })
      expect(strictBefore.mcpServers).toEqual([])

      // After install: both resolve to the absolute path and update toolsKey so kept sessions refresh.
      mkdirSync(binDir, { recursive: true })
      writeFileSync(
        cmdPath,
        process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\nexit 0\n',
        { mode: 0o755 }
      )

      const customAfter = await acpLaunchServers(tools, [], undefined, true, {
        agent: 'custom-vibe',
        dataDirectory: dataDir,
        absoluteCommandsIn: { env, cwd: dir, keepUnresolved: true }
      })
      expect(customAfter.mcpServers).toEqual([
        { name: 'tool', command: cmdPath, args: ['--stdio'], env: [] }
      ])
      expect(customAfter.toolsKey).not.toBe(customBefore.toolsKey)

      const strictAfter = await acpLaunchServers(tools, [], undefined, true, {
        agent: 'dsh',
        dataDirectory: dataDir,
        absoluteCommandsIn: { env, cwd: dir }
      })
      expect(strictAfter.mcpServers).toEqual([
        { name: 'tool', command: cmdPath, args: ['--stdio'], env: [] }
      ])
      expect(strictAfter.toolsKey).not.toBe(strictBefore.toolsKey)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
