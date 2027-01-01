import { describe, expect, it, vi } from 'vitest'
import { StdioMspConnection } from './msp-connection'
import { MuseMspAtRestCommandCatalog } from './msp-model-catalog'
import { mapMuseModelCatalogEntry, parseMuseModelCatalog } from './msp-options'
import { initializeAndOpenMuseSession } from './msp-session-lifecycle'
import {
  createFakeMuseHarness,
  createFakeMuseSessionRecord,
  FAKE_MUSE_SERVER_SCRIPT,
  IDENTITY,
  stubMspConnection
} from './muse-msp-test-harness'

describe('Muse model catalog tolerance', () => {
  it('accepts `tier` where `effort` is expected so one bad variant does not sink model/list', () => {
    const raw = {
      models: [
        {
          modelId: 'muse-spark-1.2',
          displayLabel: 'Muse Spark',
          variants: ['minimal', 'low', 'medium', 'high', 'xhigh'],
          reasoningEffortVariants: [
            { tier: 'xhigh', description: 'Use this for deepest analysis and complex fixes.' }
          ],
          defaultReasoningEffort: 'high'
        }
      ]
    }
    const { entries } = parseMuseModelCatalog(raw)
    expect(entries).toHaveLength(1)
    expect(entries[0]!.reasoningEffortVariants).toEqual([
      { effort: 'xhigh', description: 'Use this for deepest analysis and complex fixes.' }
    ])
  })

  it.each([{ description: 'x' }, { effort: null }])(
    'keeps every model when one has the unreadable variant %j',
    (variant) => {
      const { models } = parseMuseModelCatalog({
        models: [
          { modelId: 'muse-opus', displayLabel: 'Muse Opus' },
          {
            modelId: 'muse-spark-1.2',
            displayLabel: 'Muse Spark',
            variants: ['low', 'high'],
            reasoningEffortVariants: [variant]
          }
        ]
      })
      expect(models.map((model) => model.id)).toEqual(['muse-opus', 'muse-spark-1.2'])
      expect(models[1]!.efforts.map((effort) => effort.value)).toEqual(['low', 'high'])
    }
  )

  it('opens the chat when the model list cannot be read', async () => {
    const opened = await initializeAndOpenMuseSession({
      connection: stubMspConnection({
        request: vi.fn().mockResolvedValue({ models: [{ modelId: 'muse-opus' }] }),
        command: vi.fn().mockResolvedValue({
          commandId: 'c1',
          result: { session: { sessionId: 'muse-s1' }, viewCursor: 'cur-1' }
        })
      }),
      launch: createFakeMuseHarness('core').launch,
      signal: AbortSignal.timeout(5_000)
    })
    expect(opened.session.sessionId).toBe('muse-s1')
    expect(opened.catalog).toBeNull()
  })

  it('merges plain `variants` into described reasoningEffortVariants', () => {
    const entry = mapMuseModelCatalogEntry({
      modelId: 'muse-spark-1.2',
      displayLabel: 'Muse Spark',
      variants: ['minimal', 'low', 'medium', 'high', 'xhigh'],
      reasoningEffortVariants: [{ effort: 'xhigh', description: 'Deepest analysis.' }]
    })
    expect(entry.efforts.map((e) => e.value)).toEqual(['minimal', 'low', 'medium', 'high', 'xhigh'])
    expect(entry.efforts.find((e) => e.value === 'xhigh')?.description).toBe('Deepest analysis.')
    expect(entry.defaultEffort).toBeUndefined()
  })

  it('still maps a fully described catalog without duplicates', () => {
    const entry = mapMuseModelCatalogEntry({
      modelId: 'muse-opus',
      displayLabel: 'Muse Opus',
      defaultReasoningEffort: 'medium',
      variants: ['low', 'medium', 'high'],
      reasoningEffortVariants: [
        { effort: 'low', description: 'Fast' },
        { effort: 'medium', description: 'Balanced' },
        { effort: 'high', description: 'Deep' }
      ]
    })
    expect(entry.efforts.map((e) => e.value)).toEqual(['low', 'medium', 'high'])
    expect(entry.defaultEffort).toBe('medium')
  })

  it('lists skills at rest over session/start -> skill/list -> session/leave without unhandled rejections on failure', async () => {
    const launches: string[][] = []
    const leftSessions: string[] = []
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => unhandled.push(reason)
    process.on('unhandledRejection', onUnhandled)
    const makeCatalog = (envExtra: Record<string, string> = {}) =>
      new MuseMspAtRestCommandCatalog({
        resolveWorkspacePath: async () => process.cwd(),
        resolveEnvironment: async () => ({ ...process.env, ...envExtra }),
        openConnection: (launch) => {
          launches.push([...launch.args])
          const conn = new StdioMspConnection({
            command: process.execPath,
            args: ['-e', FAKE_MUSE_SERVER_SCRIPT],
            cwd: launch.cwd,
            env: launch.env
          })
          const origCommand = conn.command.bind(conn)
          conn.command = async (method, params, options) => {
            if (method === 'session/leave' && typeof params?.sessionId === 'string') {
              leftSessions.push(params.sessionId)
            }
            return origCommand(method, params, options)
          }
          return conn
        }
      })
    const catalog = makeCatalog()
    const failingCatalog = makeCatalog({ FAKE_MUSE_FAIL_SKILL_LIST: '1' })
    const record = createFakeMuseSessionRecord(IDENTITY.sessionId)
    try {
      const commands = await catalog.settled(record, 5_000, true)
      expect(commands?.map((c) => c.name)).toEqual(['compact', 'mcp', 'review'])
      expect(launches[0]).toContain('--no-session-log')
      expect(launches[0]).not.toContain('--trust-workspace')
      expect(leftSessions).toEqual(['muse-s1'])

      const failed = await failingCatalog.settled(record, 5_000, true)
      expect(failed).toBeUndefined()
      expect(leftSessions).toEqual(['muse-s1', 'muse-s1'])
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
      await catalog.closeAll()
      await failingCatalog.closeAll()
    }
  })
})
