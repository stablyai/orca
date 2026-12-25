import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseOpenCodeModelListing } from '../../opencode/model-launch/opencode-model-catalog-listing'
import {
  runAgentModelCatalogListing,
  type AgentModelCatalogRunnerOptions
} from './agent-model-catalog-probe-runner'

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
`

let folder: string
let temp: string
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'orca-listing-'))
  temp = mkdtempSync(join(folder, 'temp-'))
})
afterEach(() => {
  rmSync(folder, { recursive: true, force: true })
})

function list(
  source: string,
  options: Partial<AgentModelCatalogRunnerOptions> = {},
  args: string[] = []
): Promise<string> {
  const cli = join(folder, 'cli.cjs')
  writeFileSync(cli, source)
  // Only the listing reads this folder; the process owner keeps its own state in the real one.
  vi.stubEnv('TMPDIR', temp)
  try {
    return runAgentModelCatalogListing(
      {
        command: process.execPath,
        args: [cli, ...args],
        env: { ELECTRON_RUN_AS_NODE: '1' },
        bufferStdoutInFile: true
      },
      { site: 'file-buffered-listing-test', timeoutMs: 10_000, ...options }
    )
  } finally {
    vi.unstubAllEnvs()
  }
}

describe.skipIf(process.platform === 'win32')('file-buffered model listing', () => {
  it('keeps every model from a CLI that exits before its stdout pipe drains', async () => {
    const listing = join(folder, 'listing.txt')
    writeFileSync(listing, verboseListing())

    const models = parseOpenCodeModelListing(await list(EXITS_BEFORE_DRAIN, {}, [listing]))

    expect(models).toHaveLength(MODEL_COUNT)
    expect(models.at(-1)).toMatchObject({ id: 'openai/gpt-105', label: 'openai/GPT 105' })
    expect(models.at(-1)?.efforts?.map((effort) => effort.value)).toEqual([
      'low',
      'medium',
      'high',
      'default'
    ])
    expect(readdirSync(temp)).toEqual([])
  })

  it('writes to a file only this user can read', async () => {
    const mode = await list(
      `console.log((require('node:fs').fstatSync(1).mode & 0o777).toString(8))`
    )
    expect(mode.trim()).toBe('600')
  })

  it.each([
    ['fails', `console.error('no login'); process.exit(3)`, {}, 'exit'],
    ['times out', 'setInterval(() => {}, 1000)', { timeoutMs: 50 }, 'timeout'],
    [
      'outgrows the limit',
      `process.stdout.write('x'.repeat(5000)); setInterval(() => {}, 1000)`,
      { maxOutputBytes: 1000 },
      'output-overflow'
    ]
  ])('removes the file when the listing %s', async (_case, source, options, reason) => {
    await expect(list(source, options)).rejects.toMatchObject({ reason })
    expect(readdirSync(temp)).toEqual([])
  })

  it('removes the file when a running listing is canceled', async () => {
    const socket = join(folder, 's')
    const canceled = new AbortController()
    const server = createServer(() => canceled.abort())
    await new Promise<void>((resolve) => server.listen(socket, resolve))
    try {
      const listing = list(
        `require('node:net').connect(process.argv[2]).on('error', () => {}); setInterval(() => {}, 1000)`,
        { signal: canceled.signal },
        [socket]
      )
      await expect(listing).rejects.toMatchObject({ reason: 'stopped' })
      expect(readdirSync(temp)).toEqual([])
    } finally {
      server.close()
    }
  })

  it('lists through the pipe when the temp folder is unusable or lacks room', async () => {
    const source = `console.log(require('node:fs').fstatSync(1).isFile() ? 'file' : 'pipe')`
    expect((await list(source, { maxOutputBytes: Number.MAX_SAFE_INTEGER })).trim()).toBe('pipe')
    temp = join(folder, 'missing')
    expect((await list(source)).trim()).toBe('pipe')
  })
})
