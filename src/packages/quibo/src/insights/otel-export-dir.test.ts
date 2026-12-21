import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readOtelExportDir } from './otel-export-dir'

const s = (key: string, stringValue: string) => ({ key, value: { stringValue } })

function costLine(sessionId: string, costUsd: number, timeNano: string): string {
  return JSON.stringify({
    resourceLogs: [
      {
        scopeLogs: [
          {
            logRecords: [
              {
                timeUnixNano: timeNano,
                attributes: [
                  s('event.name', 'api_request'),
                  s('session.id', sessionId),
                  s('model', 'm1'),
                  { key: 'cost_usd', value: { doubleValue: costUsd } }
                ]
              }
            ]
          }
        ]
      }
    ]
  })
}

function spanLine(traceId: string, spanId: string): string {
  return JSON.stringify({
    resourceSpans: [
      {
        scopeSpans: [
          {
            spans: [
              {
                traceId,
                spanId,
                name: 'claude_code.interaction',
                startTimeUnixNano: '1000000000',
                endTimeUnixNano: '2000000000',
                attributes: [s('session.id', 'sess-1')]
              }
            ]
          }
        ]
      }
    ]
  })
}

describe('readOtelExportDir', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'otel-export-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('merges every jsonl file in name order and ignores other files', async () => {
    await writeFile(
      path.join(dir, 'b.jsonl'),
      `${costLine('sess-b', 0.5, '1700000000000000000')}\n`
    )
    await writeFile(
      path.join(dir, 'a.jsonl'),
      `${costLine('sess-a', 0.25, '1600000000000000000')}\n${spanLine('t1', 's1')}\n`
    )
    await writeFile(path.join(dir, 'notes.txt'), costLine('ignored', 9, '1700000000000000000'))

    const result = await readOtelExportDir(dir)

    expect(result.costEvents.map((e) => e.sessionId)).toEqual(['sess-a', 'sess-b'])
    expect(result.traces.map((t) => t.traceId)).toEqual(['t1'])
  })

  it('skips malformed lines inside a file', async () => {
    await writeFile(
      path.join(dir, 'export.jsonl'),
      `{not json\n${costLine('sess-a', 1, '1700000000000000000')}\n`
    )

    const result = await readOtelExportDir(dir)

    expect(result.costEvents).toHaveLength(1)
  })

  it('returns an empty result when the folder has no jsonl files', async () => {
    await writeFile(path.join(dir, 'readme.md'), 'no data')

    expect(await readOtelExportDir(dir)).toEqual({ traces: [], costEvents: [] })
  })

  it('returns an empty result when the folder does not exist', async () => {
    expect(await readOtelExportDir(path.join(dir, 'missing'))).toEqual({
      traces: [],
      costEvents: []
    })
  })
})
