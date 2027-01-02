import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'
import {
  createAcpModelCatalogProbe,
  type AcpModelCatalogProbeDeps
} from '../discovery/acp-model-catalog-probe'
import type { AcpSessionStartOptions } from '../protocol/acp-session-setup'
import { acpLaunchInstructions } from './acp-instructions'
import { buildCustomAcpLaunchSpec } from './custom-acp-launch-spec'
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

  it('probes workspace-relative custom ACP commands in the selected workspace while keeping built-in probes in home', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-custom-acp-model-cwd-'))
    const home = join(root, 'home')
    const workspace = join(root, 'workspace')
    const dataDirectory = join(root, 'data')
    const toolsDir = join(workspace, 'tools')
    const globalBinDir = join(root, 'global-bin')
    mkdirSync(home, { recursive: true })
    mkdirSync(toolsDir, { recursive: true })
    mkdirSync(globalBinDir, { recursive: true })
    mkdirSync(dataDirectory, { recursive: true })

    const binName = process.platform === 'win32' ? 'my-acp.cmd' : 'my-acp'
    const binPath = join(toolsDir, binName)
    const globalBinPath = join(globalBinDir, binName)
    const makeExecutable = (file: string, body: string) => {
      writeFileSync(file, body, 'utf8')
      if (process.platform !== 'win32') {
        chmodSync(file, 0o755)
      }
    }
    makeExecutable(binPath, '#!/bin/sh\nexit 0\n')
    makeExecutable(globalBinPath, '#!/bin/sh\nexit 0\n')

    const accountHome = {
      variable: process.platform === 'win32' ? 'USERPROFILE' : 'HOME',
      path: home
    } as const

    const makeSession = () => {
      const start = vi.fn(async (_options: AcpSessionStartOptions) => ({
        kind: 'new' as const,
        sessionId: 'listing-1',
        response: {
          sessionId: 'listing-1',
          models: {
            currentModelId: 'custom-model',
            availableModels: [{ modelId: 'custom-model', name: 'Custom Model' }]
          }
        }
      }))
      const connectSession = vi.fn<NonNullable<AcpModelCatalogProbeDeps['connectSession']>>(() => ({
        start,
        deleteSession: async () => ({}),
        initialize: async () => ({
          protocolVersion: 1,
          agentCapabilities: { sessionCapabilities: { delete: {} } }
        }),
        setConfigOption: async () => ({ configOptions: [] }),
        close: async () => true,
        isRunning: () => false,
        onExit: () => () => {},
        rootVerdict: Promise.resolve('spawned' as const)
      }))
      return { start, connectSession }
    }

    try {
      const relativeSpec = buildCustomAcpLaunchSpec({
        id: 'custom-rel',
        name: 'Relative ACP',
        command: process.platform === 'win32' ? '.\\tools\\my-acp.cmd' : './tools/my-acp',
        args: ['--stdio']
      })
      const relativeSession = makeSession()
      const relativeProbe = createAcpModelCatalogProbe(relativeSpec, {
        dataDirectory,
        homePath: home,
        resolveEnvironment: async () => ({ PATH: globalBinDir }),
        connectSession: relativeSession.connectSession
      })
      const resolvedFirst = await relativeProbe.resolve!(accountHome, workspace, 'recover')
      const listed = await resolvedFirst.run()
      expect(listed.models.map((model) => model.id)).toEqual(['custom-model'])
      expect(relativeSession.connectSession.mock.calls[0]?.[0].command).toBe(binPath)
      expect(relativeSession.connectSession.mock.calls[0]?.[0].cwd).toBe(workspace)
      expect(relativeSession.start.mock.calls[0]?.[0].cwd).toBe(workspace)

      // A workspace-relative path must never fall back to a PATH namesake when absent in workspace.
      const missingRelativeSpec = buildCustomAcpLaunchSpec({
        id: 'custom-rel-missing',
        name: 'Missing Relative ACP',
        command: process.platform === 'win32' ? `.\\${binName}` : `./${binName}`,
        args: ['--stdio']
      })
      const missingRelativeSession = makeSession()
      const missingRelativeProbe = createAcpModelCatalogProbe(missingRelativeSpec, {
        dataDirectory,
        homePath: home,
        resolveEnvironment: async () => ({ PATH: globalBinDir }),
        connectSession: missingRelativeSession.connectSession
      })
      const resolvedMissing = await missingRelativeProbe.resolve!(accountHome, workspace, 'recover')
      await resolvedMissing.run()
      expect(missingRelativeSession.connectSession.mock.calls[0]?.[0].command).toBe(
        join(workspace, binName)
      )

      makeExecutable(binPath, '#!/bin/sh\n# updated executable\nexit 0\n')
      const resolvedUpdated = await relativeProbe.resolve!(accountHome, workspace, 'recover')
      expect(resolvedUpdated.inputStamp).not.toBe(resolvedFirst.inputStamp)

      const relativeToolsEntry = process.platform === 'win32' ? '.\\tools' : './tools'
      const relativePathSpec = buildCustomAcpLaunchSpec({
        id: 'custom-path',
        name: 'Relative PATH ACP',
        command: 'my-acp',
        args: ['--stdio']
      })
      const refreshAfterMiss = vi.fn(async () => {})
      const pathSession = makeSession()
      const pathProbe = createAcpModelCatalogProbe(relativePathSpec, {
        dataDirectory,
        homePath: home,
        resolveEnvironment: async () => ({
          PATH: `${relativeToolsEntry}${delimiter}${globalBinDir}`
        }),
        refreshEnvironmentAfterMiss: refreshAfterMiss,
        connectSession: pathSession.connectSession
      })
      const resolvedPath = await pathProbe.resolve!(accountHome, workspace, 'recover')
      await resolvedPath.run()
      expect(refreshAfterMiss).not.toHaveBeenCalled()
      expect(pathSession.connectSession.mock.calls[0]?.[0].command).toBe(binPath)
      expect(pathSession.connectSession.mock.calls[0]?.[0].cwd).toBe(workspace)

      makeExecutable(binPath, '#!/bin/sh\n# updated again for path stamp\nexit 0\n')
      const resolvedPathUpdated = await pathProbe.resolve!(accountHome, workspace, 'recover')
      expect(resolvedPathUpdated.inputStamp).not.toBe(resolvedPath.inputStamp)

      const builtInSession = makeSession()
      const builtInProbe = createAcpModelCatalogProbe(acpLaunchSpecFor('kimi')!, {
        dataDirectory,
        homePath: home,
        resolveEnvironment: async () => ({ PATH: '/usr/bin' }),
        resolveCommand: () => '/usr/bin/kimi',
        probeVersion: async () => ({ version: '2.5.0' }),
        connectSession: builtInSession.connectSession
      })
      const resolvedBuiltIn = await builtInProbe.resolve!(
        { variable: 'KIMI_CODE_HOME', path: join(home, '.kimi') },
        workspace,
        'recover'
      )
      await resolvedBuiltIn.run()
      expect(builtInSession.connectSession.mock.calls[0]?.[0].cwd).toBe(home)
      expect(builtInSession.start.mock.calls[0]?.[0].cwd).toBe(workspace)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
