import { expect, it } from 'vitest'
import { parseAntigravityUsageEnvelope, stdoutShowsModelTurn } from './antigravity-usage-response'

it('reads agy zero-value reset times on unused windows as no reset time', () => {
  const bucket = (id: string, window: string, reset_time: string) => ({
    id,
    name: window === '5h' ? 'Five Hour Limit Remaining' : 'Weekly Limit Remaining',
    window,
    remaining_fraction: 1,
    reset_time
  })
  const reading = parseAntigravityUsageEnvelope({
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Claude and GPT models',
            buckets: [
              bucket('3p-weekly', 'weekly', '2026-12-10T12:00:00Z'),
              bucket('3p-5h', '5h', '1970-01-01T00:00:00Z')
            ]
          },
          { name: 'Gemini Models', buckets: [bucket('gemini-5h', '5h', '0001-01-01T00:00:00Z')] }
        ]
      }
    }
  })

  expect(reading?.buckets.map(({ id, resetsAt }) => ({ id, resetsAt }))).toEqual([
    { id: '3p-weekly', resetsAt: Date.UTC(2026, 11, 10, 12) },
    { id: '3p-5h', resetsAt: null },
    { id: 'gemini-5h', resetsAt: null }
  ])
  expect(reading?.session?.resetsAt).toBeNull()
})

it('treats denied_actions envelopes as a billed model turn (#13023)', () => {
  expect(
    stdoutShowsModelTurn(
      'jetski: auto-denied\n{"status":"SUCCESS","response":"","denied_actions":[{"action":"command","display_name":"RunCommand"}]}\n'
    )
  ).toBe(true)
  expect(stdoutShowsModelTurn('{"status":"SUCCESS","denied_actions":[]}\n')).toBe(false)
})
