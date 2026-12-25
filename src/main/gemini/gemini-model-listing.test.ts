import { describe, expect, it, vi } from 'vitest'
import {
  createAcpModelCatalogProbe,
  type AcpModelCatalogProbeDeps
} from '../acp/discovery/acp-model-catalog-probe'
import { GEMINI_LAUNCH_SPEC } from './gemini-acp-launch-spec'
import { parseGeminiModelListing } from './gemini-model-listing'

describe('parseGeminiModelListing', () => {
  it('parses json rows, tolerates leading notices, deduplicates, and drops invalid ids', () => {
    const payload = JSON.stringify([
      {
        modelId: 'auto',
        id: 'auto',
        name: 'Auto',
        displayName: 'Auto',
        description: 'Let Gemini CLI decide the best model for the task'
      },
      {
        modelId: 'gemini-4-neon',
        id: 'gemini-4-neon',
        name: 'Gemini 4 Neon',
        displayName: 'Gemini 4 Neon',
        description: ''
      },
      {
        id: 'gemini-4-carbon',
        name: 'Gemini 4 Carbon'
      },
      {
        modelId: 'gemini-4-neon',
        displayName: 'Duplicate Neon'
      },
      {
        modelId: '--invalid-flag',
        displayName: 'Flag-like'
      },
      {
        modelId: 'has space',
        displayName: 'Whitespace id'
      },
      {
        modelId: '',
        displayName: 'Empty id'
      },
      null,
      'not-an-object'
    ])
    const stdout = `\u001b[33mWarning: notice before json\u001b[0m\n${payload}\n`

    expect(parseGeminiModelListing(stdout)).toEqual([
      {
        id: 'auto',
        label: 'Auto',
        description: 'Let Gemini CLI decide the best model for the task',
        isDefault: false,
        efforts: [],
        effortsKnown: false
      },
      {
        id: 'gemini-4-neon',
        label: 'Gemini 4 Neon',
        isDefault: false,
        efforts: [],
        effortsKnown: false
      },
      {
        id: 'gemini-4-carbon',
        label: 'Gemini 4 Carbon',
        isDefault: false,
        efforts: [],
        effortsKnown: false
      }
    ])
  })

  it('returns an empty list for empty, non-array, or invalid JSON output', () => {
    expect(parseGeminiModelListing('')).toEqual([])
    expect(parseGeminiModelListing('Available Gemini Models:\n')).toEqual([])
    expect(parseGeminiModelListing('{"models":[]}')).toEqual([])
    expect(parseGeminiModelListing('[invalid json')).toEqual([])
  })
})

describe('GEMINI_LAUNCH_SPEC model discovery', () => {
  const accountHome = { variable: 'GEMINI_CLI_HOME', path: '/accounts/gemini' } as const

  function makeProbe(runListing: NonNullable<AcpModelCatalogProbeDeps['runListing']>) {
    return createAcpModelCatalogProbe(GEMINI_LAUNCH_SPEC, {
      dataDirectory: '/tmp/orca-gemini-test',
      homePath: '/home/test',
      resolveEnvironment: async () => ({ PATH: '/usr/bin' }),
      resolveCommand: () => '/usr/bin/gemini',
      probeVersion: async () => ({ version: '0.74.1' }),
      runListing
    })
  }

  it('lists models via --list-models -o json without opening a session', async () => {
    const runListing = vi.fn().mockResolvedValue(
      JSON.stringify([
        { modelId: 'gemini-4-neon', displayName: 'Gemini 4 Neon' },
        { modelId: 'gemini-4-carbon', displayName: 'Gemini 4 Carbon' }
      ])
    )
    const probe = makeProbe(runListing)

    const result = await probe(accountHome, { workspacePath: '/work/repo' })

    expect(runListing).toHaveBeenCalledTimes(1)
    expect(runListing.mock.calls[0]?.[0]).toMatchObject({
      command: '/usr/bin/gemini',
      args: ['--list-models', '-o', 'json'],
      cwd: '/work/repo'
    })
    expect(result.models.map((m) => ({ id: m.id, label: m.label }))).toEqual([
      { id: 'gemini-4-neon', label: 'Gemini 4 Neon' },
      { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon' }
    ])
  })

  it('fails cleanly when --list-models exits non-zero or returns no models', async () => {
    const failing = makeProbe(vi.fn().mockRejectedValue(new Error('exit 1')))
    await expect(failing(accountHome)).rejects.toThrow('exit 1')

    const empty = makeProbe(vi.fn().mockResolvedValue('[]'))
    await expect(empty(accountHome)).rejects.toThrow('gemini listed no models')
  })
})
