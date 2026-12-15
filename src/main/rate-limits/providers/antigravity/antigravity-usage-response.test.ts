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

function usageEnvelope(groups: unknown[]) {
  return { status: 'SUCCESS', command: { name: 'usage', data: { groups } } }
}

it('rejects incomplete primary Gemini groups so missing remaining_fraction never promotes 3p or 5h', () => {
  const geminiMissingAll = parseAntigravityUsageEnvelope(
    usageEnvelope([
      {
        name: 'Gemini Models',
        buckets: [
          { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h' },
          { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly' }
        ]
      },
      {
        name: 'Claude and GPT models',
        buckets: [
          {
            id: '3p-5h',
            name: 'Five Hour Limit Remaining',
            window: '5h',
            remaining_fraction: 1
          }
        ]
      }
    ])
  )
  expect(geminiMissingAll).toBeNull()

  const geminiMissingWeekly = parseAntigravityUsageEnvelope(
    usageEnvelope([
      {
        name: 'Gemini Models',
        buckets: [
          {
            id: 'gemini-5h',
            name: 'Five Hour Limit Remaining',
            window: '5h',
            remaining_fraction: 1
          },
          { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly' }
        ]
      }
    ])
  )
  expect(geminiMissingWeekly).toBeNull()
})

it('drops an incomplete secondary 3p group atomically while preserving a complete Gemini group', () => {
  const reading = parseAntigravityUsageEnvelope(
    usageEnvelope([
      {
        name: 'Gemini Models',
        buckets: [
          {
            id: 'gemini-5h',
            name: 'Five Hour Limit Remaining',
            window: '5h',
            remaining_fraction: 0.4
          },
          {
            id: 'gemini-weekly',
            name: 'Weekly Limit Remaining',
            window: 'weekly',
            remaining_fraction: 0.65
          }
        ]
      },
      {
        name: 'Claude and GPT models',
        buckets: [
          { id: '3p-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 1 },
          { id: '3p-weekly', name: 'Weekly Limit Remaining', window: 'weekly' }
        ]
      }
    ])
  )

  expect(reading?.buckets.map(({ id, usedPercent }) => ({ id, usedPercent }))).toEqual([
    { id: 'gemini-5h', usedPercent: 60 },
    { id: 'gemini-weekly', usedPercent: 35 }
  ])
  expect(reading?.session?.usedPercent).toBe(60)
  expect(reading?.weekly?.usedPercent).toBe(35)
})

it('preserves explicit zero fractions, ignores disabled buckets without fractions, empty groups, and 3p-only accounts', () => {
  const withZeroAndDisabled = parseAntigravityUsageEnvelope(
    usageEnvelope([
      {
        name: 'Gemini Models',
        buckets: [
          {
            id: 'gemini-5h',
            name: 'Five Hour Limit Remaining',
            window: '5h',
            remaining_fraction: 0
          },
          { id: 'gemini-disabled', name: 'Disabled', window: 'weekly', disabled: true }
        ]
      }
    ])
  )
  expect(withZeroAndDisabled?.buckets.map(({ id, usedPercent }) => ({ id, usedPercent }))).toEqual([
    { id: 'gemini-5h', usedPercent: 100 }
  ])

  const emptyGroups = parseAntigravityUsageEnvelope(usageEnvelope([]))
  expect(emptyGroups?.buckets).toEqual([])

  const thirdPartyOnly = parseAntigravityUsageEnvelope(
    usageEnvelope([
      {
        name: 'Claude and GPT models',
        buckets: [
          { id: '3p-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.75 }
        ]
      }
    ])
  )
  expect(thirdPartyOnly?.buckets.map(({ id, usedPercent }) => ({ id, usedPercent }))).toEqual([
    { id: '3p-5h', usedPercent: 25 }
  ])
  expect(thirdPartyOnly?.session?.usedPercent).toBe(25)
})
