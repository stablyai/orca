import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyInboxText } from './message-inbox-handlers'

const hint = (flags: [string, string][]): string =>
  emptyInboxText('t1', new Map(flags), ['dispatch:ctx_1'])

describe('emptyInboxText follow-up command', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('keeps an explicit --environment local over an ambient remote environment', () => {
    vi.stubEnv('ORCA_ENVIRONMENT', 'build-vm')
    expect(hint([['environment', 'LOCAL']])).toMatch(
      /orchestration inbox --terminal dispatch:ctx_1 --environment local\.$/
    )
  })

  it('quotes a remote environment name', () => {
    expect(hint([['environment', 'Build VM']])).toMatch(/--environment ['"]Build VM['"]\.$/)
  })

  it('never echoes a pairing code', () => {
    const text = hint([['pairing-code', 'orca://pair?code=secret']])
    expect(text).not.toContain('secret')
    expect(text).toContain('--pairing-code <same code>')
  })

  it('repeats --run so the follow-up stays inside that Run', () => {
    expect(
      hint([
        ['environment', 'local'],
        ['run', 'run a']
      ])
    ).toMatch(
      /orchestration inbox --terminal dispatch:ctx_1 --environment local --run ['"]run a['"]\.$/
    )
  })
})
