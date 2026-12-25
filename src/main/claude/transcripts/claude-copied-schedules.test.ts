import type { SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk'
import { expect, it } from 'vitest'
import { leaveSchedulesWithSource } from './claude-copied-schedules'

const NOW = Date.parse('2030-01-02T00:00:00Z')
const DAY = 86_400_000

let calls = 0
function call(name: string, text: string, toolUseResult: unknown): SessionStoreEntry[] {
  const id = `call-${(calls += 1)}`
  const row = (type: string, content: unknown[], extra: object = {}): SessionStoreEntry => ({
    type,
    uuid: `${type}-${id}`,
    sessionId: 'source',
    timestamp: '2030-01-01T00:00:00Z',
    message: { role: type, content },
    ...extra
  })
  return [
    row('assistant', [{ type: 'tool_use', id, name, input: {} }]),
    row('user', [{ type: 'tool_result', tool_use_id: id, content: text }], { toolUseResult })
  ]
}
const every = (id: string, extra: object = {}) =>
  call('CronCreate', `Scheduled ${id}`, { id, recurring: true, maxAgeMs: 30 * DAY, ...extra })
const once = (id: string, nextFireAt: number) =>
  call('CronCreate', `Scheduled ${id}`, { id, recurring: false, nextFireAt })
const carry = (attachment: object): SessionStoreEntry => ({
  type: 'attachment',
  uuid: 'carry',
  parentUuid: 'parent',
  attachment: { type: 'session_cron_carry', ...attachment }
})
const keeps = (source: SessionStoreEntry[], copied = source) =>
  leaveSchedulesWithSource(source, copied, NOW).sourceKeepsSchedules

it('leaves a copy no schedule Claude would re-arm, tells its agent, and changes nothing else', () => {
  const [cron, cronResult] = every('a')
  const others = [
    ...call('Bash', 'CronCreate', { id: 'a', stdout: 'CronCreate' }),
    ...call('CronCreate', 'Invalid cron expression', 'Error: Invalid cron expression'),
    ...every('durable', { durable: true })
  ]
  const source = [cron!, cronResult!, ...others]
  const before = structuredClone(source)

  const { entries } = leaveSchedulesWithSource(source, source, NOW)

  expect(source).toEqual(before)
  expect(entries[0]).toBe(cron)
  expect(entries[1]).not.toHaveProperty('toolUseResult')
  expect(entries[1]).toMatchObject({
    uuid: cronResult!.uuid,
    message: {
      content: [
        {
          type: 'tool_result',
          content: expect.stringMatching(/^Scheduled a\n\n.*does not run in this one/)
        }
      ]
    }
  })
  expect(entries.slice(2)).toEqual(others)
})

it('leaves behind schedules Claude carried past a compaction or out of a subagent', () => {
  const task = { id: 'a', recurring: true, createdAt: NOW - DAY, maxAgeMs: 30 * DAY }
  const source = [carry({ tasks: [task], wakeup: { prompt: 'p' }, forCalls: true })]
  expect(leaveSchedulesWithSource(source, source, NOW)).toEqual({
    entries: [carry({ tasks: [], forCalls: true })],
    sourceKeepsSchedules: true
  })
  expect(keeps([...source, carry({ tasks: [], ended: ['a'] })])).toBe(false)
  expect(keeps([carry({ tasks: [{ ...task, maxAgeMs: DAY }] })])).toBe(false)
  const oneShot = carry({ tasks: [{ id: 'b', recurring: false, createdAt: NOW - DAY }] })
  expect(keeps([...once('b', NOW - 1), oneShot])).toBe(false)
})

it('reports only schedules that were still live in the source', () => {
  const deleted = [...every('a'), ...call('CronDelete', 'Cancelled', { id: 'a' })]
  expect(keeps(every('a'))).toBe(true)
  expect(keeps(deleted)).toBe(false)
  // Forked from a reply before the deletion: the source has no task to keep.
  expect(keeps(deleted, deleted.slice(0, 2))).toBe(false)
  expect(keeps([...deleted, ...every('b')])).toBe(true)
  // Created after the copied reply.
  expect(keeps([...deleted, ...every('b')], deleted)).toBe(false)
  expect(keeps(once('a', NOW + 1))).toBe(true)
  expect(keeps(once('a', NOW - 1))).toBe(false)
  expect(keeps(every('a', { maxAgeMs: DAY }))).toBe(false)
  expect(keeps(every('a', { maxAgeMs: 0 }))).toBe(true)
  expect(keeps(every('a', { durable: true }))).toBe(false)
  expect(keeps([...every('a'), ...call('CronList', 'None', { jobs: [] })])).toBe(false)
  expect(keeps([...every('a'), ...call('CronList', 'a', { jobs: [{ id: 'a' }] })])).toBe(true)
})
