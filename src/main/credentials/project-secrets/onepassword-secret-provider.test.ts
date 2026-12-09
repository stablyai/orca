import fs from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import { resolveOnePasswordBatch } from './onepassword-secret-provider'

vi.mock('@orca/process-host', () => ({ runProcess: vi.fn() }))

const SECRETS: Record<string, string> = {
  'op://Eng/npm/token': 'npm-secret',
  'op://Eng/sentry/token': 'sentry-secret'
}

// Mirrors op 2.32.1 against a 1Password Connect API: `inject` renders the template and ends stdout
// with a newline; `read --no-newline` prints the bare value.
function fakeOp(injectSuffix: string) {
  vi.mocked(runProcess).mockImplementation(async ({ args = [] }) => {
    const stdout = args.includes('inject')
      ? fs
          .readFileSync(args[args.indexOf('-i') + 1]!, 'utf8')
          .replace(/\{\{ (\S+) \}\}/g, (_, ref: string) => SECRETS[ref]!) + injectSuffix
      : SECRETS[args.at(-1)!]!
    return { code: 0, signal: null, stdout, stderr: '', timedOut: false }
  })
}

const QUERIES = [
  { name: 'NPM_TOKEN', reference: 'op://Eng/npm/token' },
  { name: 'SENTRY_TOKEN', reference: 'op://Eng/sentry/token' }
]

afterEach(() => {
  vi.mocked(runProcess).mockReset()
})

describe('resolveOnePasswordBatch', () => {
  it('keeps the newline op inject appends out of the last secret', async () => {
    fakeOp('\n')

    const { resolved, errors } = await resolveOnePasswordBatch(QUERIES)

    expect(Object.fromEntries(resolved)).toEqual({
      NPM_TOKEN: 'npm-secret',
      SENTRY_TOKEN: 'sentry-secret'
    })
    expect(errors.size).toBe(0)
    expect(runProcess).toHaveBeenCalledTimes(1)
  })

  it('falls back to per-reference reads when op inject output has an unexpected tail', async () => {
    fakeOp('[WARN] unexpected\n')

    const { resolved } = await resolveOnePasswordBatch(QUERIES)

    expect(Object.fromEntries(resolved)).toEqual({
      NPM_TOKEN: 'npm-secret',
      SENTRY_TOKEN: 'sentry-secret'
    })
    expect(vi.mocked(runProcess).mock.calls.map(([spec]) => spec.args?.[1])).toEqual([
      'inject',
      'read',
      'read'
    ])
  })
})
