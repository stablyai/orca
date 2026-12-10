import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { expect, it } from 'vitest'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import { heldStatusSummaries } from './structured-agent-session-status-summary'

const ROOT = join(__dirname, '../../../../..')
// The field explains a held chat to renderer display only; it must never steer main, plugins or mobile.
const ALLOWED = new Set([
  'src/shared/agent-session/agent-session-wire.ts',
  'src/shared/agent-session/view/agent-session-status-snapshot-fold.ts',
  'src/main/native-chat/agent-session-wire/observations/structured-agent-session-status-feed.ts',
  'src/main/native-chat/agent-session-wire/observations/structured-agent-session-status-summary.ts',
  'src/main/native-chat/agent-session-wire/observations/structured-agent-session-status-summary-equality.ts'
])

function* sources(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) {
      continue
    }
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      yield* sources(path)
    } else if (/\.(ts|tsx|mts|js|mjs)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
      yield path
    }
  }
}

it('keeps usageLimitSwitch out of every non-renderer reader', () => {
  const readers = ['src/main', 'src/shared', 'src/cli', 'src/preload', 'src/packages', 'mobile']
    .flatMap((dir) => [...sources(join(ROOT, dir))])
    .map((path) => relative(ROOT, path).replaceAll('\\', '/'))
    .filter((path) => !ALLOWED.has(path))
    .filter((path) => /\busageLimitSwitch\b/.test(readFileSync(join(ROOT, path), 'utf8')))
  expect(readers).toEqual([])
})

it('names the held cut to clients only while the switch is undecided, never on main', () => {
  const failed = {
    sessionId: 's',
    status: 'idle',
    turnOutcome: 'failure',
    latestPrompt: 'fix it'
  } as AgentSessionStatusSummary
  const cut = { turnItemId: 'orca:t1' }
  const pending = heldStatusSummaries(failed, true, 'pending', cut)
  expect(pending.summary).toMatchObject({ status: 'working', usageLimitSwitch: cut })
  expect(pending.held.status).toBe('working')
  expect(pending.held.usageLimitSwitch).toBeUndefined()
  // Moved: the note says so; main keeps the row working until the continuation is accepted.
  const switched = heldStatusSummaries(failed, true, 'switched', cut)
  expect(switched.summary).toBe(switched.held)
  expect(switched.held.status).toBe('working')
  expect(heldStatusSummaries(failed, false, false, cut).summary).toBe(failed)
})
