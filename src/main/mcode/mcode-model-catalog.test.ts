import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { MCODE_DIALECT } from '../acp/acp-dialects/mcode-dialect'
import { createAcpModelCatalogProbe } from '../acp/discovery/acp-model-catalog-probe'
import type { ModelInfo } from '../acp/generated/acp-protocol.generated'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'
import { acpModelMenuModels } from '../acp/options/acp-model-menu'
import { mcodeConfigModelCatalog } from './mcode-model-catalog'
import { parseMcodeConfig } from './mcode-config-schema'

const M4 = 'minimax/MiniMax-M4'
const FLASH = 'minimax/MiniMax-M3.1-Flash'
const M3 = 'minimax/MiniMax-M3'
const LEVELS = ['default', 'low', 'medium', 'high', 'xhigh', 'max']

const listing = (config: string | null) =>
  mcodeConfigModelCatalog(parseMcodeConfig(config)).map((row) => [
    row.id,
    row.label,
    row.isDefault,
    row.efforts.map((effort) => effort.value),
    row.defaultEffort
  ])

it('lists what config.yaml declares the way a chat lists it, and nothing mcode would not serve', () => {
  expect(
    listing(`
defaultModel: custom_provider:gateway/big-model
provider:
  minimax:
    models:
      MiniMax-M4: { enabled: false }
      MiniMax-M3.1-Flash: {}
      MiniMax-M3: { thinking_config: { mode: forced_off } }
custom_provider:
  gateway:
    models:
      big-model: { name: Big, thinking: { effortOptions: [low, high], defaultEffort: low } }
      small-model:
        thinking_config: { mode: switchable }
        variants: { thinking: {}, none-thinking: {} }
      hidden-model: { enabled: false }
  off: { enabled: false, models: { x: {} } }
  gone: { withdrawn: true, models: { y: {} } }
  minimax-legacy: { options: { baseURL: 'https://agent.minimax.io/anthropic' }, models: { MiniMax-M3: {} } }
  other: { options: { baseURL: 'https://example.com/v1' }, models: { 'MiniMax-M3': {} } }
`)
  ).toEqual([
    [FLASH, 'MiniMax M3.1 Flash', false, LEVELS, 'default'],
    [M3, 'MiniMax M3 (minimax)', false, [], undefined],
    ['custom_provider:gateway/big-model', 'Big', true, ['low', 'high'], 'low'],
    ['custom_provider:gateway/small-model', 'small-model', false, ['off', 'on'], 'on'],
    ['custom_provider:other/MiniMax-M3', 'MiniMax M3 (other)', false, [], undefined]
  ])
})

it('lists the shipped models on mcode own default when config.yaml is absent or unreadable', () => {
  const shipped = [
    [M4, 'MiniMax M4', false, LEVELS, 'default'],
    [FLASH, 'MiniMax M3.1 Flash', true, LEVELS, 'default'],
    [M3, 'MiniMax M3', false, ['off', 'on'], 'on']
  ]
  for (const config of [
    null,
    '',
    'provider: [',
    'just text',
    'provider: { minimax: { models: 7 } }'
  ]) {
    expect(listing(config), String(config)).toEqual(shipped)
  }
})

it('lists an official model its config adds beyond what mcode shipped', () => {
  // mcode fetches its catalog into config.yaml between releases, so it outgrows any shipped list.
  expect(
    listing(`
defaultModel: minimax/DeepSeek-Flash
provider:
  minimax:
    model_order: [MiniMax-M4, DeepSeek-Flash, MiniMax-M3.1-Flash, MiniMax-M3]
    models:
      MiniMax-M3: { name: M3, thinking_config: { mode: switchable, default_value: "true" }, variants: { none-thinking: {}, thinking: {} } }
      MiniMax-M3.1-Flash: { name: M3.1-Flash, thinking_config: { mode: forced_on }, thinking: { effortOptions: [low, high], defaultEffort: low } }
      MiniMax-M4: { name: M4, thinking_config: { mode: forced_on }, thinking: { effortOptions: [low, high], defaultEffort: low } }
      DeepSeek-Flash: { name: DeepSeek-Flash, thinking_config: { mode: forced_on }, thinking: { effortOptions: [low, high], defaultEffort: high } }
`)
  ).toEqual([
    [M4, 'MiniMax M4', false, ['low', 'high'], 'low'],
    ['minimax/DeepSeek-Flash', 'DeepSeek-Flash', true, ['low', 'high'], 'high'],
    [FLASH, 'MiniMax M3.1 Flash', false, ['low', 'high'], 'low'],
    [M3, 'MiniMax M3', false, ['off', 'on'], 'on']
  ])
})

const defaults = (config: string) =>
  mcodeConfigModelCatalog(parseMcodeConfig(config))
    .filter((row) => row.isDefault)
    .map((row) => row.id)

it('flags as default the model mcode runs first', () => {
  // A default naming mcode's migrated legacy copy selects the official model.
  expect(
    defaults(`
defaultModel: custom_provider:minimax-legacy/MiniMax-M3
defaultModelVariant: thinking
custom_provider:
  minimax-legacy:
    options: { baseURL: 'https://agent.minimax.io/anthropic' }
    models: { MiniMax-M3: {} }
`)
  ).toEqual([M3])
  // No default named: the first of mcode's model_order that it serves.
  expect(
    defaults(`
provider:
  minimax:
    model_order: [MiniMax-M2.7, MiniMax-M3, MiniMax-M4, MiniMax-M3.1-Flash]
`)
  ).toEqual([M3])
})

it("reads a default's variant from mcode's own key, not from inside the default model", () => {
  const config = (head: string) => `
${head}
custom_provider:
  gateway:
    models:
      foo: { variants: { slow: {}, fast: {} } }
`
  expect(
    defaults(config('defaultModel: custom_provider:gateway/foo\ndefaultModelVariant: slow'))
  ).toEqual(['custom_provider:gateway/foo#slow'])
  // mcode selects none for a `#variant` inside `defaultModel`; the shipped default stands.
  expect(defaults(config('defaultModel: custom_provider:gateway/foo#slow'))).toEqual([FLASH])
})

it("starts a default thinking switch on the effort mcode's own default names", () => {
  const starts = (config: string) => {
    const row = mcodeConfigModelCatalog(parseMcodeConfig(config)).find((model) => model.isDefault)
    return [row?.id, row?.defaultEffort, row?.declaredDefaultEffort]
  }
  // Shipped M3 thinks by default; the variant mcode's config names outranks that.
  expect(starts('defaultModel: minimax/MiniMax-M3\n')).toEqual([M3, 'on', 'on'])
  for (const variant of ['none-thinking', '""']) {
    expect(
      starts(`defaultModel: minimax/MiniMax-M3\ndefaultModelVariant: ${variant}\n`),
      variant
    ).toEqual([M3, 'off', 'off'])
  }
  // A model the config restates keeps only the default it states.
  const restated = (thinking: string, model = '') => `
defaultModel: minimax/MiniMax-M3
provider:
  minimax:
    models:
      MiniMax-M3: { ${model}thinking_config: { mode: switchable${thinking} }, variants: { thinking: {}, none-thinking: {} } }
`
  expect(starts(restated(''))).toEqual([M3, 'off', 'off'])
  expect(starts(restated(', default_value: "true"'))).toEqual([M3, 'on', 'on'])
  // mcode reads `defaultValue` as `default_value`, and a model's own `defaultVariant` before either.
  const own = 'defaultVariant: none-thinking, '
  expect(starts(restated(', defaultValue: "true"'))).toEqual([M3, 'on', 'on'])
  expect(starts(restated(', default_value: "true"', own))).toEqual([M3, 'off', 'off'])
  // The variant mcode's config names still outranks the model's.
  expect(
    starts(`defaultModelVariant: thinking${restated(', default_value: "true"', own)}`)
  ).toEqual([M3, 'on', 'on'])
})

// `mcode acp` 0.8.4: the `session/new` list for the shipped models.
const ALWAYS_THINKS = { mode: 'forced_on', defaultEffort: 'default', effortOptions: LEVELS }
const CAN_THINK = { mode: 'switchable', effortOptions: [] }
function recorded(name: string, model: string, variant?: 'thinking' | 'none-thinking'): ModelInfo {
  return {
    modelId: `minimax/${model}${variant ? `#${variant}` : ''}`,
    name,
    _meta: {
      'minimax-code/model': {
        providerId: 'minimax',
        modelId: model,
        ...(variant ? { variant } : {}),
        thinking: variant ? CAN_THINK : ALWAYS_THINKS
      }
    }
  }
}
const RECORDED = [
  recorded('M4', 'MiniMax-M4'),
  recorded('M3.1-Flash', 'MiniMax-M3.1-Flash'),
  recorded('M3', 'MiniMax-M3', 'none-thinking'),
  recorded('M3 · thinking', 'MiniMax-M3', 'thinking')
]

it("lists the rows a chat's picker lists for the session's own models", () => {
  const picker = acpModelMenuModels({
    dialect: MCODE_DIALECT,
    modelOption: null,
    effortOption: null,
    state: { availableModels: RECORDED, currentModelId: FLASH },
    currentModel: undefined
  })
  const withoutDefault = ({ isDefault: _default, ...row }: { isDefault: boolean }) => row
  expect(mcodeConfigModelCatalog(null).map(withoutDefault)).toEqual(picker.map(withoutDefault))
})

it("lists from the account's config.yaml with no session and no handshake", async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-mcode-model-catalog-'))
  try {
    const home = join(root, 'home')
    const config = join(home, 'config.yaml')
    await mkdir(home)
    await writeFile(
      config,
      'defaultModel: custom_provider:gateway/big-model\ncustom_provider:\n  gateway:\n    models:\n      big-model: { name: Big }\n'
    )
    const spec = acpLaunchSpecFor('minimax-code')
    if (!spec) {
      throw new Error('MiniMax Code has no ACP launch spec')
    }
    const probe = createAcpModelCatalogProbe(spec, {
      dataDirectory: join(root, 'data'),
      homePath: root,
      resolveEnvironment: async () => ({ PATH: root }),
      resolveCommand: () => join(root, 'mcode'),
      probeVersion: async () => ({ version: '0.8.8' }),
      connect: () => {
        throw new Error('a config listing opens no connection')
      }
    })
    const listed = await probe({ variable: 'MINIMAX_DATA_DIR', path: home })
    expect([listed.origin, listed.configured, listed.models.map((row) => row.id)]).toEqual([
      'probe',
      { model: 'custom_provider:gateway/big-model' },
      [M4, FLASH, M3, 'custom_provider:gateway/big-model']
    ])
    // The rows belong to the bytes the launch stamp hashed, not to an edit made after it.
    if (!probe.resolve) {
      throw new Error('the probe cannot be stamped apart from its listing')
    }
    const stamped = await probe.resolve({ variable: 'MINIMAX_DATA_DIR', path: home }, root)
    await writeFile(config, 'defaultModel: minimax/MiniMax-M3\n')
    expect((await stamped.run()).configured).toEqual({ model: 'custom_provider:gateway/big-model' })
    // The next listing reads the edited file.
    expect((await probe({ variable: 'MINIMAX_DATA_DIR', path: home })).configured).toEqual({
      model: M3
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
