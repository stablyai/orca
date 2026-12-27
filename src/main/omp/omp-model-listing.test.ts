import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { createAcpModelCatalogProbe } from '../acp/discovery/acp-model-catalog-probe'
import { acpLaunchSpecFor } from '../agent-acp/acp-launch-registry'

const dataDirectory = mkdtempSync(join(tmpdir(), 'orca-omp-listing-'))
afterAll(() => rmSync(dataDirectory, { recursive: true, force: true }))

const RUNNING = 'anthropic/claude-fable-5-2'
const OFF = { value: 'off', name: 'Off' }
const AUTO = { value: 'auto', name: 'Auto', description: 'Auto-detect per prompt' }

// Shaped like omp 19.8.14's replies; an ACP session reports thinking levels for its current model only.
const configOptions = [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select' as const,
    currentValue: RUNNING,
    options: [RUNNING, 'anthropic/claude-haiku-4-5', 'openai/gpt-4.1', 'custom/unlisted'].map(
      (value) => ({ value, name: value })
    )
  },
  {
    id: 'thinking',
    name: 'Thinking',
    category: 'thought_level',
    type: 'select' as const,
    currentValue: 'auto',
    options: [OFF, AUTO, { value: 'max', name: 'max' }]
  }
]
const cliListing = JSON.stringify({
  models: [
    { provider: 'anthropic', selector: RUNNING, thinking: ['low'] },
    { provider: 'anthropic', selector: 'anthropic/claude-haiku-4-5', thinking: ['minimal', 'low'] },
    { provider: 'openai', selector: 'openai/gpt-4.1', thinking: null }
  ]
})

it("fills the efforts OMP's session leaves out from its CLI listing", async () => {
  const probe = createAcpModelCatalogProbe(acpLaunchSpecFor('omp')!, {
    dataDirectory,
    homePath: '/home/test',
    resolveEnvironment: async () => ({ PATH: '/usr/bin' }),
    resolveCommand: () => '/usr/bin/omp',
    probeVersion: async () => ({ version: '19.8.14' }),
    runListing: async ({ args }) => (args.join(' ') === 'models --json' ? cliListing : ''),
    connectSession: () => ({
      start: async () => ({
        kind: 'new',
        sessionId: 'listing',
        response: { sessionId: 'listing', configOptions }
      }),
      deleteSession: async () => ({}),
      initialize: async () => ({ protocolVersion: 1, agentCapabilities: {} }),
      setConfigOption: async () => ({ configOptions }),
      close: async () => true,
      isRunning: () => false,
      onExit: () => () => {},
      rootVerdict: Promise.resolve('spawned')
    })
  })

  const { models } = await probe(
    { variable: 'PI_CODING_AGENT_DIR', path: '/accounts/omp' },
    { workspacePath: '/work/repo' }
  )

  expect(
    models.map(({ id, efforts, effortsKnown }) => [id, efforts.map((e) => e.value), effortsKnown])
  ).toEqual([
    [RUNNING, ['off', 'auto', 'max'], undefined],
    ['anthropic/claude-haiku-4-5', ['off', 'auto', 'minimal', 'low'], undefined],
    ['openai/gpt-4.1', ['off', 'auto'], undefined],
    ['custom/unlisted', [], false]
  ])
})
