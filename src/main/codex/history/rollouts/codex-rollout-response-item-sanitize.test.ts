import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import {
  cleanCodexRolloutFile,
  isOrphanCodexToolOutput,
  stripOrphanCodexToolOutputs
} from './codex-rollout-response-item-sanitize'

const record = (payload: Record<string, unknown>) =>
  JSON.stringify({ type: 'response_item', timestamp: '2026-01-01T00:00:00Z', payload })

it('names a tool output without a call an orphan, keeping every answer', () => {
  expect(isOrphanCodexToolOutput({ type: 'function_call_output', output: 'mail' })).toBe(true)
  expect(isOrphanCodexToolOutput({ type: 'function_call_output', call_id: ' ', output: 'x' })).toBe(
    true
  )
  expect(isOrphanCodexToolOutput({ type: 'custom_tool_call_output', call_id: 7 })).toBe(true)
  expect(isOrphanCodexToolOutput({ type: 'function_call_output', call_id: 'call_1' })).toBe(false)
  expect(isOrphanCodexToolOutput({ type: 'function_call', name: 'x' })).toBe(false)
})

it('strips orphan tool outputs from a rollout and leaves every other line alone', () => {
  const kept = [
    JSON.stringify({ type: 'session_meta', payload: { id: 'thread' } }),
    record({ type: 'function_call_output', call_id: 'call_1', output: 'ok' }),
    record({ type: 'function_call', call_id: 'call_2', name: 'shell', arguments: '{}' }),
    'not json',
    ''
  ]
  const orphan = record({
    type: 'function_call_output',
    id: 'fco_1',
    name: 'orca_mail',
    namespace: 'agent',
    output: 'mail'
  })
  const rollout = [...kept.slice(0, 1), orphan, orphan, ...kept.slice(1)].join('\n')
  expect(stripOrphanCodexToolOutputs(rollout)).toEqual({ rollout: kept.join('\n'), removed: 2 })
  expect(stripOrphanCodexToolOutputs(kept.join('\n'))).toEqual({
    rollout: kept.join('\n'),
    removed: 0
  })
})

it('cleans a plain rollout file in place and is idempotent', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-codex-rollout-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'rollout-thread.jsonl')
  const kept = [
    JSON.stringify({ type: 'session_meta', payload: { id: 'thread' } }),
    record({ type: 'function_call_output', call_id: 'call_1', output: 'ok' }),
    ''
  ]
  const orphan = record({ type: 'function_call_output', name: 'orca_mail', output: 'mail' })
  await writeFile(path, [...kept.slice(0, 1), orphan, ...kept.slice(1)].join('\n'))

  await expect(cleanCodexRolloutFile(path)).resolves.toEqual({ removed: 1 })
  await expect(readFile(path, 'utf8')).resolves.toBe(kept.join('\n'))
  await expect(cleanCodexRolloutFile(path)).resolves.toEqual({ removed: 0 })
})

it('refuses a compressed rollout it cannot decode', async () => {
  await expect(cleanCodexRolloutFile('/rollouts/rollout-thread.jsonl.zst')).rejects.toThrow(
    'compressed'
  )
})
