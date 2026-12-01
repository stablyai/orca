// @orca-isolated-worker -- The suite runs the bundled history selection worker.
import { once } from 'node:events'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { expect, it } from 'vitest'
import { observeClaudeImport } from './journal-claude-import-projection'
import { claudeImportTestEntries } from './journal-claude-import-worker-bundle.test-fixture'
import {
  a,
  row,
  sessionId,
  stopHookFeedback,
  u,
  setupClaudeImportFixture
} from './journal-claude-import.test-fixture'
import type { ClaudeSelectionWorkerData } from './journal-claude-selection-entry'

const fixture = setupClaudeImportFixture()

it('reads each parent link once across 1,000 siblings behind 1,000 progress rows', async () => {
  const project = join(fixture.root, 'projects', '-workspace')
  await mkdir(project, { recursive: true })
  const snapshotPath = join(project, `${sessionId}.jsonl`)
  const progress = Array.from({ length: 1_000 }, (_, index) =>
    row(`p-${index}`, index === 0 ? 'feedback' : `p-${index - 1}`, 'progress')
  )
  // A split assistant response shares its message ID across sibling transcript rows.
  const siblings = Array.from({ length: 1_000 }, (_, index) =>
    row(`s-${index}`, 'p-999', 'assistant', {
      message: {
        id: 'siblings',
        role: 'assistant',
        content: [{ type: 'tool_use', id: `tool-${index}`, name: 'Read', input: {} }]
      }
    })
  )
  const rows = [u, a, stopHookFeedback('feedback', 'a', 'Retry.'), ...progress, ...siblings]
  const content = Buffer.from(`${rows.map((entry) => JSON.stringify(entry)).join('\n')}\n`)
  await writeFile(snapshotPath, content)
  const observed = observeClaudeImport(snapshotPath, undefined, new AbortController().signal)
  observed.write(content)
  await observed.end()

  const lookups = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))
  const workerData: ClaudeSelectionWorkerData & { entry: string; lookups: typeof lookups } = {
    sessionId,
    snapshotPath,
    hostTools: observed.hostTools(),
    ...observed.locationMaps(),
    entry: claudeImportTestEntries().selection,
    lookups
  }
  const worker = new Worker(
    `const { workerData } = require('node:worker_threads')
    const { parentByUuid, lookups, entry } = workerData
    const get = parentByUuid.get.bind(parentByUuid)
    parentByUuid.get = (uuid) => {
      Atomics.add(lookups, 0, 1)
      return get(uuid)
    }
    require(entry)`,
    { eval: true, workerData, env: { ...process.env, CLAUDE_CONFIG_DIR: fixture.root } }
  )
  try {
    const [reply]: unknown[] = await once(worker, 'message')
    expect(reply).toMatchObject({ ok: true })
    expect(Atomics.load(lookups, 0)).toBe(2_003)
    expect(observed.locationMaps().positions.has('p-0')).toBe(false)
  } finally {
    await worker.terminate()
  }
})

it('restores 1,000 trailing preserved meta rows in causal O(N) order without location-lookup sorting', async () => {
  const project = join(fixture.root, 'projects', '-workspace')
  await mkdir(project, { recursive: true })
  const snapshotPath = join(project, `${sessionId}.jsonl`)
  const metaCount = 1_000
  const trailingMeta = Array.from({ length: metaCount }, (_, index) =>
    stopHookFeedback(`m-${index}`, index === 0 ? 'a' : `m-${index - 1}`, `Warning ${index}.`)
  )
  // Duplicate updates in reverse order invert physical lineIndex relative to causal parent->child order.
  const scrambledDuplicates = Array.from({ length: metaCount }, (_, index) => {
    const target = metaCount - 1 - index
    return stopHookFeedback(
      `m-${target}`,
      target === 0 ? 'a' : `m-${target - 1}`,
      `Updated warning ${target}.`
    )
  })
  const rows = [u, a, ...trailingMeta, ...scrambledDuplicates]
  const content = Buffer.from(`${rows.map((entry) => JSON.stringify(entry)).join('\n')}\n`)
  await writeFile(snapshotPath, content)
  const observed = observeClaudeImport(snapshotPath, undefined, new AbortController().signal)
  observed.write(content)
  await observed.end()

  const lookups = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))
  const workerData: ClaudeSelectionWorkerData & { entry: string; lookups: typeof lookups } = {
    sessionId,
    snapshotPath,
    hostTools: observed.hostTools(),
    ...observed.locationMaps(),
    entry: claudeImportTestEntries().selection,
    lookups
  }
  const worker = new Worker(
    `const { workerData } = require('node:worker_threads')
    const { positions, lookups, entry } = workerData
    const get = positions.get.bind(positions)
    positions.get = (uuid) => {
      Atomics.add(lookups, 0, 1)
      return get(uuid)
    }
    require(entry)`,
    { eval: true, workerData, env: { ...process.env, CLAUDE_CONFIG_DIR: fixture.root } }
  )
  try {
    const [reply]: unknown[] = await once(worker, 'message')
    expect(reply).toMatchObject({ ok: true })
    // 2 selected messages + 1,000 trailing meta rows = 1,002 lookups (no O(K log K) sort).
    expect(Atomics.load(lookups, 0)).toBe(metaCount + 2)
    const encoded = (reply as { ok: true; encodedItems: Uint8Array }).encodedItems
    const items = JSON.parse(Buffer.from(encoded).toString('utf8')) as {
      identity: { uuid: string }
    }[]
    expect(items.map((item) => item.identity.uuid)).toEqual([
      'u',
      'a',
      ...Array.from({ length: metaCount }, (_, index) => `m-${index}`)
    ])
  } finally {
    await worker.terminate()
  }
})
