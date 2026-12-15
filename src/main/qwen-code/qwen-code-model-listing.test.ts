import { describe, expect, it, vi } from 'vitest'
import {
  createAcpModelCatalogProbe,
  type AcpModelCatalogProbeDeps
} from '../acp/discovery/acp-model-catalog-probe'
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

  function makeProbe(
    version: string,
    runListing: NonNullable<AcpModelCatalogProbeDeps['runListing']>
  ) {
    return createAcpModelCatalogProbe(QWEN_CODE_LAUNCH_SPEC, {
      dataDirectory: '/tmp/orca-qwen-test',
      homePath: '/home/test',
      resolveEnvironment: async () => ({ PATH: '/usr/bin' }),
      resolveCommand: () => '/usr/bin/qwen',
      probeVersion: async () => ({ version }),
      runListing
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

  it.each(['0.28.7', '0.29.0', '0.29.1', '0.29.1-nightly.20261201.1948bd1f'])(
    'does not run --list-models on Qwen Code %s, which rejects the flag',
    async (version) => {
      const runListing = vi.fn()
      const probe = makeProbe(version, runListing)

      await expect(probe(accountHome)).rejects.toThrow('lists its models only through its chats')
      expect(runListing).not.toHaveBeenCalled()
    }
  )

  it('fails cleanly when --list-models exits non-zero or returns no models', async () => {
    const failing = makeProbe('1.0.0-preview.2', vi.fn().mockRejectedValue(new Error('exit 1')))
    await expect(failing(accountHome)).rejects.toThrow('exit 1')

    const empty = makeProbe('1.0.0-preview.2', vi.fn().mockResolvedValue('MODEL\n'))
    await expect(empty(accountHome)).rejects.toThrow('qwen-code listed no models')
  })
})
