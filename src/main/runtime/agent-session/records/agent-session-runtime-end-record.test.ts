import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readAgentSessionRuntimeEnds } from './agent-session-runtime-end-record'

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
  it('names the reboot only for a run older than this boot', () => {
    const ends = readAgentSessionRuntimeEnds(
      stateWith({
        'unended-before-boot': { startedAt: BOOTED_AT - HOUR },
        'unended-this-boot': { startedAt: BOOTED_AT + HOUR },
        'shutdown-quit': {
          startedAt: BOOTED_AT - HOUR,
          end: { trigger: 'quit', at: BOOTED_AT - 20_000 }
        },
        'quit-this-boot': {
          startedAt: BOOTED_AT + HOUR,
          end: { trigger: 'update', at: BOOTED_AT + 2 * HOUR }
        }
      }),
      BOOTED_AT
    )
    expect(Object.fromEntries(ends ?? [])).toEqual({
      // Where a crash ends the agents too, the crash is what cut the reply.
      'unended-before-boot': process.platform === 'win32' ? 'crash' : 'reboot',
      'unended-this-boot': 'crash',
      'shutdown-quit': 'reboot',
      'quit-this-boot': 'update'
    })
  })

  it('keeps a long-ago quit as a quit where a quit ends the agents', () => {
    const ends = readAgentSessionRuntimeEnds(
      stateWith({
        old: {
          startedAt: BOOTED_AT - 30 * HOUR,
          end: { trigger: 'quit', at: BOOTED_AT - 20 * HOUR }
        }
      }),
      BOOTED_AT
    )
    // A kept agent outlives the quit and dies with the machine; elsewhere the quit cut it.
    expect(ends?.get('old')).toBe(process.platform === 'win32' ? 'quit' : 'reboot')
  })
})
