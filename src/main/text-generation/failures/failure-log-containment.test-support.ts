import { inspect } from 'node:util'
import { expect, vi, type MockInstance } from 'vitest'

/** Inert ASCII markers standing in for user words, paths and agent output in failure inputs. */
export const MARKERS = {
  out: 'SYNTH_OUT_7F3A',
  err: 'SYNTH_ERR_7F3A',
  label: 'SYNTH_LABEL_7F3A',
  msg: 'SYNTH_MSG_7F3A',
  path: 'SYNTH_PATH_7F3A',
  argv: 'SYNTH_ARGV_7F3A',
  nest: 'SYNTH_NEST_7F3A',
  code: 'ESYNTHMARKER',
  slug: 'SYNTH_SLUG_7F3A',
  worktree: 'SYNTH_WT_7F3A',
  session: 'SYNTH_SESSION_7F3A',
  operation: 'SYNTH_OP_7F3A',
  stderr: 'SYNTH_STDERR_7F3A'
} as const

export const ALL_MARKERS: readonly string[] = Object.values(MARKERS)

/** JSON that never throws: bigints become strings, repeated objects and anything JSON cannot
 *  represent become placeholders. Error properties are covered by the inspect form below. */
export function safeJson(value: unknown): string {
  const seen = new WeakSet<object>()
  try {
    return (
      JSON.stringify(value, (_key, inner: unknown) => {
        if (typeof inner === 'bigint') {
          return inner.toString()
        }
        if (typeof inner === 'object' && inner !== null) {
          if (seen.has(inner)) {
            return '[cycle]'
          }
          seen.add(inner)
        }
        return inner
      }) ?? '[unserializable]'
    )
  } catch {
    return '[unserializable]'
  }
}

/** Both forms: inspect keeps Error own properties, causes and stacks; JSON keeps plain data. */
export function serializedForms(value: unknown): string {
  return `${inspect(value, { depth: Infinity, showHidden: true, getters: false })}\n${safeJson(value)}`
}

export function expectNoMarkers(values: readonly unknown[]): void {
  const text = values.map(serializedForms).join('\n')
  for (const marker of ALL_MARKERS) {
    expect(text, `marker ${marker} reached a log`).not.toContain(marker)
  }
}

export type ConsoleLevel = 'error' | 'warn' | 'info' | 'log' | 'debug'
export type ConsoleCall = { level: ConsoleLevel; args: unknown[] }

const LEVELS: readonly ConsoleLevel[] = ['error', 'warn', 'info', 'log', 'debug']

/** Silences and records every console level; call restore in afterEach. */
export function captureConsole(): { calls: ConsoleCall[]; restore: () => void } {
  const calls: ConsoleCall[] = []
  const spies: MockInstance[] = LEVELS.map((level) =>
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      calls.push({ level, args })
    })
  )
  return { calls, restore: () => spies.forEach((spy) => spy.mockRestore()) }
}
