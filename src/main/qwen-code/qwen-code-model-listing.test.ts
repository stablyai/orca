import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  createAcpModelCatalogProbe,
  type AcpModelCatalogProbeDeps
} from '../acp/discovery/acp-model-catalog-probe'
import { acpListingNeedsChatFolder } from '../acp/discovery/acp-model-discovery-policy'
import type { AcpSessionStartOptions } from '../acp/protocol/acp-session-setup'
import { AcpAuthRequiredError } from '../acp/transport/acp-errors'
import { createAgentModelCatalogService } from '../native-chat/agent-model-catalog/agent-model-catalog-service'
import { AgentModelCatalogStore } from '../native-chat/agent-model-catalog/agent-model-catalog-store'
import { agentReadsProjectModelConfig } from '../native-chat/agent-model-catalog/agent-project-model-override'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import { QWEN_CODE_LAUNCH_SPEC } from './qwen-code-acp-launch-spec'
import { parseQwenCodeModelListing } from './qwen-code-model-listing'

describe('parseQwenCodeModelListing', () => {
  it('parses Qwen --list-models rows, strips ANSI/headers, deduplicates, and drops invalid or truncated ids', () => {
    const stdout = [
      '\u001b[1mMODEL\u001b[0m',
      '---',
      '  Qwen 4 Max (qwen-subscription/qwen4-max)  ',
      'Qwen 3.8 (Preview) (qwen-subscription/qwen3.8-preview)',
      'Duplicate Label (qwen-subscription/qwen4-max)',
      'qwen3.5-plus',
      'Truncated Custom (provider/some-model-name-over-forty-ch…)',
      'Unknown option (--list-models)',
      'Warning: no models available.',
      'Error:',
      ''
    ].join('\r\n')

    expect(parseQwenCodeModelListing(stdout)).toEqual([
      {
        id: 'qwen-subscription/qwen4-max',
        label: 'Qwen 4 Max',
        isDefault: false,
        efforts: [],
        effortsKnown: false
      },
      {
        id: 'qwen-subscription/qwen3.8-preview',
        label: 'Qwen 3.8 (Preview)',
        isDefault: false,
        efforts: [],
        effortsKnown: false
      },
      {
        id: 'qwen3.5-plus',
        label: 'qwen3.5-plus',
        isDefault: false,
        efforts: [],
        effortsKnown: false
      }
    ])
  })

  it('returns an empty list for empty or warning-only output', () => {
    expect(parseQwenCodeModelListing('')).toEqual([])
    expect(parseQwenCodeModelListing('MODEL\nWarning: no models available.\n')).toEqual([])
  })
})

describe('QWEN_CODE_LAUNCH_SPEC model discovery', () => {
  const accountHome = { variable: 'QWEN_HOME', path: '/accounts/qwen' } as const
  const dataDirectory = mkdtempSync(join(tmpdir(), 'orca-qwen-listing-'))
  afterAll(() => rmSync(dataDirectory, { recursive: true, force: true }))

  function makeProbe(
    version: string,
    runListing: NonNullable<AcpModelCatalogProbeDeps['runListing']>,
    connectSession?: AcpModelCatalogProbeDeps['connectSession']
  ) {
    return createAcpModelCatalogProbe(QWEN_CODE_LAUNCH_SPEC, {
      dataDirectory,
      homePath: '/home/test',
      resolveEnvironment: async () => ({ PATH: '/usr/bin' }),
      resolveCommand: () => '/usr/bin/qwen',
      probeVersion: async () => ({ version }),
      runListing,
      ...(connectSession ? { connectSession } : {})
    })
  }

  it.each(['1.0.0-preview', '1.0.0-preview.2', '1.0.0'])(
    'lists models via --list-models on Qwen Code %s',
    async (version) => {
      const runListing = vi
        .fn()
        .mockResolvedValue('MODEL\nQwen 4 Max (qwen-subscription/qwen4-max)\n')
      const probe = makeProbe(version, runListing)

      const result = await probe(accountHome, { workspacePath: '/work/repo' })

      expect(runListing).toHaveBeenCalledTimes(1)
      expect(runListing.mock.calls[0]?.[0]).toMatchObject({
        command: '/usr/bin/qwen',
        args: ['--list-models'],
        cwd: '/work/repo'
      })
      expect(result.models.map((m) => m.id)).toEqual(['qwen-subscription/qwen4-max'])
    }
  )

  function makeSession() {
    const start = vi.fn(async (_options: AcpSessionStartOptions) => ({
      kind: 'new' as const,
      sessionId: 'listing',
      response: {
        sessionId: 'listing',
        models: {
          currentModelId: 'qwen4-max(openai)',
          availableModels: [
            { modelId: 'qwen4-max(openai)', name: 'Max', _meta: { baseModelId: 'qwen4-max' } },
            { modelId: 'qwen4-max(anthropic)', name: 'Max', _meta: { baseModelId: 'qwen4-max' } }
          ]
        }
      }
    }))
    const deleteSession = vi.fn(async (_sessionId: string) => ({}))
    const connect = vi.fn<NonNullable<AcpModelCatalogProbeDeps['connectSession']>>(() => ({
      start,
      deleteSession,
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
    return { start, deleteSession, connect }
  }

  it.each(['0.30.8', '0.30.9-nightly.20261220.15911151', '0.31.1'])(
    'lists the ids chats use from a deleted session in a private folder on Qwen Code %s',
    async (version) => {
      const runListing = vi.fn()
      const session = makeSession()

      const result = await makeProbe(
        version,
        runListing,
        session.connect
      )(accountHome, { workspacePath: '/work/repo' })

      expect(result.models.map((model) => model.id)).toEqual([
        'qwen4-max(openai)',
        'qwen4-max(anthropic)'
      ])
      const folder = session.start.mock.calls[0]?.[0].cwd ?? ''
      expect(dirname(folder)).toBe(join(dataDirectory, 'acp-listing-sessions', 'qwen-code'))
      expect(session.connect.mock.calls[0]?.[0].env).toMatchObject({
        QWEN_HOME: accountHome.path,
        QWEN_RUNTIME_DIR: folder
      })
      expect(session.deleteSession).toHaveBeenCalledExactlyOnceWith('listing')
      expect(runListing).not.toHaveBeenCalled()
    }
  )

  // The last one is the newest nightly that sorts below the first release with session/delete.
  it.each([
    '0.28.7',
    '0.29.1-nightly.20261201.1948bd1f',
    '0.30.0',
    '0.30.6-nightly.20261219.ae885622'
  ])('starts nothing on Qwen Code %s, which may keep the session', async (version) => {
    const runListing = vi.fn()
    const session = makeSession()
    const probe = makeProbe(version, runListing, session.connect)

    await expect(probe(accountHome, { workspacePath: '/work/repo' })).rejects.toThrow(
      'lists its models only through its chats'
    )
    expect(session.connect).not.toHaveBeenCalled()
    expect(runListing).not.toHaveBeenCalled()
  })

  function makeChatService(probe: ReturnType<typeof makeProbe>) {
    const record = agentSessionRecordFixture({
      sessionId: 'chat',
      provider: 'qwen-code',
      accountHome
    })
    const service = createAgentModelCatalogService({
      store: new AgentModelCatalogStore(),
      getConversation: () => undefined,
      getRecord: () => record,
      drivesRecord: () => true,
      resolveAccountHome: async () => accountHome,
      recordWorkspacePath: async () => '/work/a',
      agentReadsProjectModelConfig,
      workspaceMayOverrideDefaultModel: async () => false,
      listsInChatFolder: new Set(
        acpListingNeedsChatFolder(QWEN_CODE_LAUNCH_SPEC.modelDiscovery) ? ['qwen-code'] : []
      ),
      probes: { 'qwen-code': probe }
    })
    onTestFinished(() => service.stop())
    const reportChatModels = () =>
      service.recordLiveListing(record.sessionId, {
        models: [{ id: 'qwen4-max(openai)', label: 'Max', isDefault: false, efforts: [] }]
      })
    return { service, reportChatModels }
  }

  it('offers the models a chat reported to every other folder of the account', async () => {
    const session = makeSession()
    const { service, reportChatModels } = makeChatService(
      makeProbe('0.30.0', vi.fn(), session.connect)
    )
    reportChatModels()

    for (const folder of [{ workspacePath: '/work/b' }, {}]) {
      const read = await service.read({ agent: 'qwen-code', waitForListing: true, ...folder })
      expect(read.origin === 'unknown' ? [] : read.models.map((model) => model.id)).toEqual([
        'qwen4-max(openai)'
      ])
    }
    expect(session.connect).not.toHaveBeenCalled()
  })

  it('keeps the models a chat reported when its sign-in lives in the project', async () => {
    const session = makeSession()
    session.start.mockRejectedValue(new AcpAuthRequiredError('Authentication failed'))
    const { service, reportChatModels } = makeChatService(
      makeProbe('0.31.1', vi.fn(), session.connect)
    )
    await service.read({ agent: 'qwen-code', waitForListing: true, workspacePath: '/work/b' })
    expect(session.start).toHaveBeenCalled()
    reportChatModels()

    const read = await service.read({
      agent: 'qwen-code',
      waitForListing: true,
      workspacePath: '/work/b'
    })
    expect(read).not.toHaveProperty('unavailable')
    expect(read.origin === 'unknown' ? [] : read.models.map((model) => model.id)).toEqual([
      'qwen4-max(openai)'
    ])
  })

  it('fails cleanly when --list-models exits non-zero or returns no models', async () => {
    const failing = makeProbe('1.0.0-preview.2', vi.fn().mockRejectedValue(new Error('exit 1')))
    await expect(failing(accountHome)).rejects.toThrow('exit 1')

    const empty = makeProbe('1.0.0-preview.2', vi.fn().mockResolvedValue('MODEL\n'))
    await expect(empty(accountHome)).rejects.toThrow('qwen-code listed no models')
  })
})
