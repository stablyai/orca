import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readAcpModelWindowCatalog, withAcpModelWindows } from './acp-model-window-catalog'

async function home(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'orca-acp-window-'))
}

describe('readAcpModelWindowCatalog', () => {
  it('reads the windows an OMP account states for its own models', async () => {
    const directory = await home()
    await writeFile(
      join(directory, 'models.yml'),
      [
        'providers:',
        '  magpie:',
        '    models:',
        '      - id: group/deep-think',
        '        contextWindow: 272000',
        '      - id: codex/gpt-6.2-sol',
        '        contextWindow: 512000',
        '      - id: opencode-go/deepseek-v4-pro',
        '        contextWindow: 1048576',
        ''
      ].join('\n')
    )
    const windows = await readAcpModelWindowCatalog({
      agent: 'omp',
      env: { PI_CODING_AGENT_DIR: directory },
      directory
    })
    // A routing group's own budget stands; the backend's larger window never replaces it.
    expect(windows.get('magpie/group/deep-think')).toBe(272000)
    expect(windows.get('magpie/codex/gpt-6.2-sol')).toBe(512000)
    expect(windows.get('magpie/opencode-go/deepseek-v4-pro')).toBe(1048576)
  })

  it('states no window for a model an OMP account leaves without one', async () => {
    const directory = await home()
    await writeFile(
      join(directory, 'models.yml'),
      ['providers:', '  magpie:', '    models:', '      - id: group/deep-think', ''].join('\n')
    )
    const windows = await readAcpModelWindowCatalog({
      agent: 'omp',
      env: { PI_CODING_AGENT_DIR: directory },
      directory
    })
    expect(windows.has('magpie/group/deep-think')).toBe(false)
  })

  it('reads the limits an OpenCode config states for its provider models', async () => {
    const directory = await home()
    const config = join(directory, 'opencode')
    await mkdir(config, { recursive: true })
    await writeFile(
      join(config, 'opencode.json'),
      JSON.stringify({
        provider: {
          'test-provider': {
            models: {
              'wide/model': { limit: { context: 450000, output: 32000 } },
              'narrow/model': { limit: { context: 128000 } },
              'unknown/model': {}
            }
          }
        }
      })
    )
    const windows = await readAcpModelWindowCatalog({
      agent: 'opencode',
      env: { XDG_CONFIG_HOME: directory },
      directory
    })
    expect(windows.get('test-provider/wide/model')).toBe(450000)
    expect(windows.get('test-provider/narrow/model')).toBe(128000)
    expect(windows.has('test-provider/unknown/model')).toBe(false)
  })

  it('reads the context lengths a Hermes home cached for its models', async () => {
    const directory = await home()
    await writeFile(
      join(directory, 'context_length_cache.yaml'),
      [
        'context_lengths:',
        '  codex/gpt-6.2-sol@https://example.test/v1: 512000',
        '  codex/gpt-6.2-astra@https://example.test/v1: 272000',
        ''
      ].join('\n')
    )
    const windows = await readAcpModelWindowCatalog({
      agent: 'hermes',
      env: { HERMES_HOME: directory },
      directory
    })
    expect(windows.get('codex/gpt-6.2-sol')).toBe(512000)
    expect(windows.get('codex/gpt-6.2-astra')).toBe(272000)
  })

  it('leaves a model unknown when its endpoints disagree on the window', async () => {
    const directory = await home()
    await writeFile(
      join(directory, 'context_length_cache.yaml'),
      [
        'context_lengths:',
        '  codex/gpt-6.2-sol@https://one.test/v1: 512000',
        '  codex/gpt-6.2-sol@https://two.test/v1: 128000',
        ''
      ].join('\n')
    )
    const windows = await readAcpModelWindowCatalog({
      agent: 'hermes',
      env: { HERMES_HOME: directory },
      directory
    })
    expect(windows.has('codex/gpt-6.2-sol')).toBe(false)
  })

  it('states no window for an agent without a catalog of its own', async () => {
    const windows = await readAcpModelWindowCatalog({
      agent: 'grok',
      env: {},
      directory: await home()
    })
    expect(windows.size).toBe(0)
  })

  it('leaves every model without a window when a catalog cannot be parsed', async () => {
    const directory = await home()
    await writeFile(join(directory, 'models.yml'), 'providers: [unclosed\n  bad yaml: :')
    const windows = await readAcpModelWindowCatalog({
      agent: 'omp',
      env: { PI_CODING_AGENT_DIR: directory },
      directory
    })
    // A broken catalog must not abort the chat's model discovery.
    expect(windows.size).toBe(0)
  })
})

describe('withAcpModelWindows', () => {
  it('gives a listed model the window of the catalog entry it names', async () => {
    const directory = await home()
    await writeFile(
      join(directory, 'models.yml'),
      [
        'providers:',
        '  magpie:',
        '    models:',
        '      - id: codex/gpt-6.2-sol',
        '        contextWindow: 512000',
        ''
      ].join('\n')
    )
    const models = await withAcpModelWindows(
      [{ id: 'magpie/codex/gpt-6.2-sol', label: 'Sol', isDefault: false, efforts: [] }],
      'omp',
      { PI_CODING_AGENT_DIR: directory },
      directory
    )
    expect(models[0]?.contextWindowTokens).toBe(512000)
  })

  it('gives a listed model the window of the catalog entry behind its provider prefix', async () => {
    const directory = await home()
    await writeFile(
      join(directory, 'context_length_cache.yaml'),
      ['context_lengths:', '  codex/gpt-6.2-sol@https://example.test/v1: 512000', ''].join('\n')
    )
    const models = await withAcpModelWindows(
      [{ id: 'custom:magpie:codex/gpt-6.2-sol', label: 'Sol', isDefault: false, efforts: [] }],
      'hermes',
      { HERMES_HOME: directory },
      directory
    )
    expect(models[0]?.contextWindowTokens).toBe(512000)
  })
})
