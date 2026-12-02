import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  codexEffectiveContextWindow,
  readCodexProviderModelWindows
} from './codex-provider-model-window'

function accountHome(files: Record<string, string>): string {
  const home = mkdtempSync(join(tmpdir(), 'codex-account-home-'))
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(home, name), content)
  }
  return home
}

describe('the effective window a Codex turn is measured against', () => {
  it('scales the model window by its effective percent', () => {
    expect(
      codexEffectiveContextWindow({
        context_window: 512_000,
        effective_context_window_percent: 95
      })
    ).toBe(486_400)
  })

  it('reads neither the family ceiling nor the compaction trigger as the window', () => {
    expect(
      codexEffectiveContextWindow({
        context_window: 272_000,
        effective_context_window_percent: 95,
        max_context_window: 872_000,
        auto_compact_token_limit: 250_000
      })
    ).toBe(258_400)
  })

  it('leaves a model without a window unconfirmed', () => {
    expect(codexEffectiveContextWindow({ effective_context_window_percent: 95 })).toBeUndefined()
  })
})

describe('the provider catalog of the running account home', () => {
  it('reads the catalog the account home configures for its provider', async () => {
    const home = accountHome({
      'config.toml': 'model_provider = "magpie"\nmodel_catalog_json = "magpie-models.json"\n',
      'magpie-models.json': JSON.stringify({
        models: [
          {
            slug: 'codex/gpt-6.2-sol',
            context_window: 512_000,
            effective_context_window_percent: 95
          }
        ]
      }),
      'models_cache.json': JSON.stringify({
        models: [{ slug: 'gpt-6.2-sol', context_window: 500_000 }]
      })
    })
    const catalog = await readCodexProviderModelWindows(home)
    expect(catalog.provider).toBe('magpie')
    expect(catalog.source).toBe(join(home, 'magpie-models.json'))
    expect(catalog.windows.get('codex/gpt-6.2-sol')).toBe(486_400)
    // The other provider's model is not this catalog's to answer for.
    expect(catalog.windows.get('gpt-6.2-sol')).toBeUndefined()
  })

  it('falls back to the account home model cache when no catalog is configured', async () => {
    const home = accountHome({
      'config.toml': 'model_provider = "openai"\n',
      'models_cache.json': JSON.stringify({
        models: [
          {
            slug: 'gpt-6.2-astra',
            context_window: 272_000,
            effective_context_window_percent: 95,
            max_context_window: 872_000
          }
        ]
      })
    })
    const catalog = await readCodexProviderModelWindows(home)
    expect(catalog.source).toBe(join(home, 'models_cache.json'))
    expect(catalog.windows.get('gpt-6.2-astra')).toBe(258_400)
  })

  it('answers nothing for an account home with no readable catalog', async () => {
    const home = accountHome({ 'config.toml': 'model_provider = "magpie"\n' })
    const catalog = await readCodexProviderModelWindows(home)
    expect(catalog.windows.size).toBe(0)
  })
})
