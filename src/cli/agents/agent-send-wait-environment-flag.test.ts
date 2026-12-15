import { describe, expect, it } from 'vitest'
import type { RuntimeClient } from '../runtime/client'
import { environmentFlag } from './agent-send-wait'

describe('agent send environment flag suggestion', () => {
  it('binds a dash-prefixed environment name with = so it parses as a value', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: environmentFlag reads only the flags map and the selector off the client.
    const suggestion = environmentFlag(new Map([['environment', '--lab']]), {} as RuntimeClient)
    expect(suggestion).toContain('--environment=--lab')
    // JSON.stringify's quotes would be stripped by the shell and reparse --lab as a flag.
    expect(suggestion).not.toContain('"--lab"')
  })

  it('binds a client environment selector the same way', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: environmentFlag reads only the flags map and the selector off the client.
    const suggestion = environmentFlag(new Map(), {
      environmentSelector: '--staging'
    } as RuntimeClient)
    expect(suggestion).toContain('--environment=--staging')
  })

  it('stays empty without an environment or pairing code', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: environmentFlag reads only the flags map and the selector off the client.
    expect(environmentFlag(new Map(), {} as RuntimeClient)).toBe('')
  })
})
