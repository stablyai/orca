import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { AUTOMATION_HANDLERS } from './automations'
import {
  paginateAutomationRuns,
  parseAutomationRunCursor
} from '../../shared/automations/history/automation-run-cursor'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('automations runs --cursor validation', () => {
  it.each(['bogus', 'x:1234', ':1234', '5abc', '1798593245785', '0', '12.5', ' 12', '12 '])(
    'rejects malformed --cursor %j before reading runs',
    async (cursor) => {
      const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
      const call = vi.spyOn(client, 'call').mockRejectedValue(new Error('Unexpected runtime call'))

      await expect(
        AUTOMATION_HANDLERS['automations runs']({
          flags: new Map([
            ['id', 'automation'],
            ['cursor', cursor]
          ]),
          client,
          cwd: '/unused',
          json: true
        })
      ).rejects.toMatchObject({
        code: 'invalid_argument',
        message: expect.stringContaining('--cursor')
      })
      expect(call).not.toHaveBeenCalled()
    }
  )

  it.each(['1798593245785:run-1', '25'])('sends a valid --cursor %j unchanged', async (cursor) => {
    const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
    const call = vi.spyOn(client, 'call').mockResolvedValue({
      id: 'request',
      ok: true,
      result: { runs: [], nextCursor: null },
      _meta: { runtimeId: 'host' }
    })
    vi.spyOn(process.stdout, 'write').mockReturnValue(true)

    await AUTOMATION_HANDLERS['automations runs']({
      flags: new Map([
        ['id', 'automation'],
        ['cursor', cursor]
      ]),
      client,
      cwd: '/unused',
      json: true
    })

    expect(call).toHaveBeenCalledWith(
      'automation.runs',
      expect.objectContaining({ cursor, automationId: 'automation' })
    )
  })
})

describe('parseAutomationRunCursor', () => {
  it('reads keyset cursors and legacy offsets, and refuses damaged values', () => {
    expect(parseAutomationRunCursor('1798593245785:run-1')).toEqual({
      kind: 'key',
      createdAt: 1798593245785,
      id: 'run-1'
    })
    expect(parseAutomationRunCursor('25')).toEqual({ kind: 'offset', offset: 25 })
    for (const bad of ['', 'bogus', 'x:1234', ':1234', '5abc', '1798593245785', '0', '-5', '1.5']) {
      expect(parseAutomationRunCursor(bad)).toBeNull()
    }
  })

  it('does not turn a damaged cursor into an offset while paginating', () => {
    const runs = Array.from({ length: 4 }, (_, index) => ({
      id: `run-${index}`,
      createdAt: 1000 - index
    })) as Parameters<typeof paginateAutomationRuns>[0]
    // 损坏的游标按"从头开始"处理，不能因为 parseInt 前缀是数字就跳到第 5 条之后。
    expect(paginateAutomationRuns(runs, 2, '5abc').runs.map((run) => run.id)).toEqual([
      'run-0',
      'run-1'
    ])
  })
})
