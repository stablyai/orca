import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import {
  createAcpModelCatalogProbe,
  type AcpModelCatalogProbeDeps
} from '../acp/discovery/acp-model-catalog-probe'
import type { AcpSessionStartOptions } from '../acp/protocol/acp-session-setup'
import { QWEN_CODE_LAUNCH_SPEC } from './qwen-code-acp-launch-spec'

describe('Qwen Code model listing on releases without --list-models', () => {
  const accountHome = { variable: 'QWEN_HOME', path: '/accounts/qwen' } as const
  const dataDirectory = mkdtempSync(join(tmpdir(), 'orca-qwen-listing-'))
  afterAll(() => rmSync(dataDirectory, { recursive: true, force: true }))

  function makeProbe(
    version: string,
    runListing: NonNullable<AcpModelCatalogProbeDeps['runListing']>,
    connectSession: AcpModelCatalogProbeDeps['connectSession']
  ) {
    return createAcpModelCatalogProbe(QWEN_CODE_LAUNCH_SPEC, {
      dataDirectory,
      homePath: '/home/test',
      resolveEnvironment: async () => ({ PATH: '/usr/bin' }),
      resolveCommand: () => '/usr/bin/qwen',
      probeVersion: async () => ({ version }),
      runListing,
      connectSession
    })
  }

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
})
