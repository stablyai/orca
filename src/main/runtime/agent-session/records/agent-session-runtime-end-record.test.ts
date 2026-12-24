import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  beginAgentSessionRuntimeRecord,
  previousAgentSessionRuntimeStartedAt,
  readAgentSessionRuntimeEnds,
  recordAgentSessionRuntimeEndAsync
} from './agent-session-runtime-end-record'

const HOUR = 60 * 60_000
const BOOTED_AT = 1_800_000_000_000

let directory: string | null = null

function stateWith(records: Record<string, object>): string {
  directory = mkdtempSync(join(tmpdir(), 'runtime-end-'))
  mkdirSync(join(directory, 'agent-session-runtimes'))
  for (const [runtime, record] of Object.entries(records)) {
    writeFileSync(
      join(directory, 'agent-session-runtimes', `${runtime}.json`),
      JSON.stringify({ runtime, ...record })
    )
  }
  return directory
}

afterEach(() => {
  if (directory) {
    rmSync(directory, { recursive: true, force: true })
    directory = null
  }
})

describe('runtime ends across an OS reboot', () => {
  it('names the reboot only for a quit older than this boot', () => {
    const ends = readAgentSessionRuntimeEnds(
      stateWith({
        'unended-before-boot': { startedAt: BOOTED_AT - HOUR },
        'unended-this-boot': { startedAt: BOOTED_AT + HOUR },
        'shutdown-quit': {
          startedAt: BOOTED_AT - HOUR,
          end: { trigger: 'quit', at: BOOTED_AT - 20_000 }
        },
        // An update restarts Orca at once: what it cut is its own.
        'update-before-boot': {
          startedAt: BOOTED_AT - HOUR,
          end: { trigger: 'update', at: BOOTED_AT - 20_000 }
        },
        'quit-this-boot': {
          startedAt: BOOTED_AT + HOUR,
          end: { trigger: 'update', at: BOOTED_AT + 2 * HOUR }
        }
      }),
      BOOTED_AT
    )
    expect(Object.fromEntries(ends ?? [])).toEqual({
      // No end recorded: the crash may have come long before the reboot.
      'unended-before-boot': 'crash',
      'unended-this-boot': 'crash',
      'shutdown-quit': 'reboot',
      'update-before-boot': 'update',
      'quit-this-boot': 'update'
    })
  })

  it('keeps a long-ago quit as a quit', () => {
    const ends = readAgentSessionRuntimeEnds(
      stateWith({
        old: {
          startedAt: BOOTED_AT - 30 * HOUR,
          end: { trigger: 'quit', at: BOOTED_AT - 20 * HOUR }
        }
      }),
      BOOTED_AT
    )
    // The quit may have ended the agents itself; the reboot came hours later.
    expect(ends?.get('old')).toBe('quit')
  })

  it('persists graceful runtime end asynchronously without losing the first trigger', async () => {
    directory = mkdtempSync(join(tmpdir(), 'runtime-end-async-'))
    beginAgentSessionRuntimeRecord(directory, 'runtime-async-1', BOOTED_AT + HOUR)
    await Promise.all([
      recordAgentSessionRuntimeEndAsync('update', BOOTED_AT + 2 * HOUR),
      recordAgentSessionRuntimeEndAsync('quit', BOOTED_AT + 3 * HOUR)
    ])
    const ends = readAgentSessionRuntimeEnds(directory, BOOTED_AT)
    expect(ends?.get('runtime-async-1')).toBe('update')
  })
})

it('tells no earlier run apart from one whose record cannot be read', async () => {
  expect(await previousAgentSessionRuntimeStartedAt(stateWith({}), 'this')).toBeUndefined()
  const state = stateWith({ last: { startedAt: BOOTED_AT } })
  expect(await previousAgentSessionRuntimeStartedAt(state, 'this')).toBe(BOOTED_AT)
  writeFileSync(join(state, 'agent-session-runtimes', 'torn.json'), '{')
  expect(await previousAgentSessionRuntimeStartedAt(state, 'this')).toBeNull()
})
