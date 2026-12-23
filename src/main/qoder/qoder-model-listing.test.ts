import { describe, expect, it } from 'vitest'
import { parseQoderModelListing } from './qoder-model-listing'

describe('parseQoderModelListing', () => {
  it('parses plain and parenthesized model lines, strips ANSI/headers, deduplicates, and drops invalid rows', () => {
    const stdout = [
      '\u001b[1mMODEL\u001b[0m',
      '---',
      '  Auto (auto)  ',
      'Qwen4-Max (qwen4-max)',
      'Duplicate (qwen4-max)',
      'DeepSeek-V4-Pro',
      'Truncated (some-overlong-model-name-truncated…)',
      'Unknown option (--list-models)',
      'Warning: sign in to list models.',
      'Error:',
      ''
    ].join('\r\n')

    expect(parseQoderModelListing(stdout)).toEqual([
      {
        id: 'auto',
        label: 'Auto',
        isDefault: true,
        efforts: [],
        effortsKnown: false
      },
      {
        id: 'qwen4-max',
        label: 'Qwen4-Max',
        isDefault: false,
        efforts: [],
        effortsKnown: false
      },
      {
        id: 'DeepSeek-V4-Pro',
        label: 'DeepSeek-V4-Pro',
        isDefault: false,
        efforts: [],
        effortsKnown: false
      }
    ])
  })

  it('marks bare Auto as default and returns an empty list for empty or warning-only output', () => {
    expect(parseQoderModelListing('MODEL\nAuto\nQwen4-Max\n')).toEqual([
      { id: 'Auto', label: 'Auto', isDefault: true, efforts: [], effortsKnown: false },
      { id: 'Qwen4-Max', label: 'Qwen4-Max', isDefault: false, efforts: [], effortsKnown: false }
    ])
    expect(parseQoderModelListing('')).toEqual([])
    expect(parseQoderModelListing('MODEL\nWarning: no models available.\n')).toEqual([])
  })
})
