import { describe, expect, it } from 'vitest'
import {
  collapseDuplicateOpenCodeAgents,
  decideOpenCodeDuplicate
} from './opencode-duplicate-picker'

describe('OpenCode duplicate picker', () => {
  it('treats the same major as one install and keeps different majors apart', () => {
    expect(
      decideOpenCodeDuplicate({
        bothFound: true,
        sameFile: false,
        aliasSameInstall: true,
        opencodeVersion: '2.6.7',
        opencode2Version: '2.6.7'
      })
    ).toEqual({ duplicate: true, major: 2 })
    expect(
      decideOpenCodeDuplicate({
        bothFound: true,
        sameFile: false,
        aliasSameInstall: false,
        opencodeVersion: '1.18.32',
        opencode2Version: '2.6.7'
      })
    ).toEqual({ duplicate: false, major: null })
  })

  it('shows one OpenCode entry and keeps a saved opencode or opencode2 choice', () => {
    const detected = ['claude', 'opencode2', 'opencode'] as const
    const sameV2 = { duplicate: true, major: 2 as const }
    expect(collapseDuplicateOpenCodeAgents(detected, sameV2)).toEqual(['claude', 'opencode2'])
    expect(collapseDuplicateOpenCodeAgents(detected, sameV2, 'opencode')).toEqual([
      'claude',
      'opencode'
    ])
    expect(collapseDuplicateOpenCodeAgents(detected, { duplicate: false, major: null })).toEqual([
      'claude',
      'opencode2',
      'opencode'
    ])
  })

  it('treats one shared file as a duplicate when a version is missing', () => {
    expect(
      decideOpenCodeDuplicate({
        bothFound: true,
        sameFile: true,
        aliasSameInstall: false,
        opencodeVersion: null,
        opencode2Version: '2.6.7'
      })
    ).toEqual({ duplicate: true, major: 2 })
  })
})
