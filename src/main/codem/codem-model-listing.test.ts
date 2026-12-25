import { describe, expect, it } from 'vitest'
import { CODEM_MODEL_LISTING_ARGS, parseCodemModelListing } from './codem-model-listing'

// Trimmed from `codem model list --json` (0.1.295): the router's built-ins report efforts, a
// tenant-disabled row reports available: false, and custom/managed are the user's own endpoints.
const LISTING = JSON.stringify({
  default: [
    {
      model: 'codem/auto',
      base_url: 'https://codem.feishu.cn/models/v1/chat/completions',
      apikey: '<built-in>',
      selected: false,
      available: true,
      efforts: [
        { id: 'low', label: 'low', wire_value: 'low' },
        { id: 'medium', label: 'medium', wire_value: 'medium' }
      ],
      default_effort: { id: 'medium', label: 'medium', wire_value: 'medium' }
    },
    {
      model: 'codem-router/deepseek-v4.1-flash',
      apikey: '<built-in>',
      selected: true,
      available: true,
      efforts: [{ id: 'high', label: 'high', wire_value: 'high' }],
      default_effort: { id: 'high', label: 'high', wire_value: 'high' }
    },
    {
      model: 'codem-router/tenant-disabled',
      apikey: '<built-in>',
      selected: false,
      available: false,
      efforts: []
    },
    {
      model: 'codem-router/deepseek-v4.1-flash',
      apikey: '<built-in>',
      selected: false,
      available: true,
      efforts: []
    }
  ],
  custom: [{ model: 'custom-acme/endpoint-1', selected: false, available: true }],
  managed: [{ model: 'custom-acme/endpoint-2', selected: false, available: true }]
})

describe('parseCodemModelListing', () => {
  it('flattens every group, drops unavailable rows and duplicates, and marks the selected model default', () => {
    expect(parseCodemModelListing(LISTING)).toEqual([
      {
        id: 'codem/auto',
        label: 'CodeM Auto',
        isDefault: false,
        efforts: [],
        effortsKnown: false
      },
      {
        id: 'codem-router/deepseek-v4.1-flash',
        label: 'CodeM Router DeepSeek V4.1 Flash',
        isDefault: true,
        efforts: [],
        effortsKnown: false
      },
      {
        id: 'custom-acme/endpoint-1',
        label: 'Custom Acme Endpoint 1',
        isDefault: false,
        efforts: [],
        effortsKnown: false
      },
      {
        id: 'custom-acme/endpoint-2',
        label: 'Custom Acme Endpoint 2',
        isDefault: false,
        efforts: [],
        effortsKnown: false
      }
    ])
  })

  // Efforts are launch-time only: `session/set_config_option` is -32601, so offering one in the
  // picker would silently do nothing.
  it('reports no efforts even when the listing carries them', () => {
    expect(
      parseCodemModelListing(LISTING).every(
        (model) => model.efforts.length === 0 && model.effortsKnown === false
      )
    ).toBe(true)
  })

  it('returns no models for empty, non-JSON or shapeless output', () => {
    expect(parseCodemModelListing('')).toEqual([])
    expect(parseCodemModelListing('正在检查模型…\n')).toEqual([])
    expect(parseCodemModelListing('{"default":"nope"}')).toEqual([])
  })

  it('asks the CLI for its listing without opening the TUI', () => {
    expect(CODEM_MODEL_LISTING_ARGS).toEqual(['model', 'list', '--json'])
  })
})
