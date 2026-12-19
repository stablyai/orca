import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseOpenCodeModelListing } from '../../opencode/model-launch/opencode-model-catalog-listing'
import { runAgentModelCatalogListing } from './agent-model-catalog-probe-runner'

const MODEL_COUNT = 106

// Shaped like `opencode models --verbose`: an ID line, then a pretty-printed block with nested variants.
function verboseListing(): string {
  return Array.from({ length: MODEL_COUNT }, (_, index) => {
    const id = `openai/gpt-${index}`
    const variants = Object.fromEntries(
      ['low', 'medium', 'high'].map((effort) => [
        effort,
        { reasoningEffort: effort, include: ['reasoning.encrypted_content'] }
      ])
    )
    const meta = {
      id: `gpt-${index}`,
      name: `GPT ${index}`,
      cost: { cache: { read: 1 } },
      variants
    }
    return `${id}\n${JSON.stringify(meta, null, 2)}\n`
  }).join('')
}

// Stands in for Bun's exit: writes queued behind a full pipe are dropped, while a file takes them all.
const EXITS_BEFORE_DRAIN = `
const { fstatSync, readFileSync, writeSync } = require('node:fs')
const listing = readFileSync(process.argv[2])
writeSync(1, fstatSync(1).isFile() ? listing : listing.subarray(0, 16 * 1024))
process.exit(0)
`

let folder: string | undefined
afterEach(() => {
  if (folder) {
    rmSync(folder, { recursive: true, force: true })
  }
})

describe.skipIf(process.platform === 'win32')('file-buffered model listing', () => {
  it('keeps every model from a CLI that exits before its stdout pipe drains', async () => {
    folder = mkdtempSync(join(tmpdir(), 'orca-listing-'))
    const cli = join(folder, 'cli.cjs')
    const listing = join(folder, 'listing.txt')
    writeFileSync(cli, EXITS_BEFORE_DRAIN)
    writeFileSync(listing, verboseListing())

    const stdout = await runAgentModelCatalogListing(
      {
        command: process.execPath,
        args: [cli, listing],
        env: { ELECTRON_RUN_AS_NODE: '1' },
        bufferStdoutInFile: true
      },
      { site: 'file-buffered-listing-test', timeoutMs: 10_000 }
    )
    const models = parseOpenCodeModelListing(stdout)

    expect(models).toHaveLength(MODEL_COUNT)
    expect(models.at(-1)).toMatchObject({ id: 'openai/gpt-105', label: 'openai/GPT 105' })
    expect(models.at(-1)?.efforts?.map((effort) => effort.value)).toEqual([
      'low',
      'medium',
      'high',
      'default'
    ])
  })

  it('reports an overflow when the watchdog stops a CLI past the cap', async () => {
    folder = mkdtempSync(join(tmpdir(), 'orca-listing-'))
    const cli = join(folder, 'cli.cjs')
    writeFileSync(cli, "process.stdout.write('x'.repeat(5000)); setTimeout(() => {}, 10_000)")

    const listing = runAgentModelCatalogListing(
      {
        command: process.execPath,
        args: [cli],
        env: { ELECTRON_RUN_AS_NODE: '1' },
        bufferStdoutInFile: true
      },
      { site: 'file-buffered-listing-test', timeoutMs: 8_000, maxOutputBytes: 1000 }
    )

    await expect(listing).rejects.toMatchObject({ reason: 'output-overflow' })
  })
})
