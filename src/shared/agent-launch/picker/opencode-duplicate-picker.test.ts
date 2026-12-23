import { describe, expect, it } from 'vitest'
import { buildNewTabAgentMenuRows } from './agent-launch-picker-rows'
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

  it('collapses duplicate OpenCode in Chat UI rows without hiding an enabled alias when the other is disabled', () => {
    const sameV2 = { duplicate: true, major: 2 as const }
    const baseArgs = {
      detectedOnHost: ['claude', 'opencode', 'opencode2'] as const,
      chatAgents: ['claude', 'opencode', 'opencode2'] as const,
      hostChatAnswer: () => 'yes' as const,
      chatProgram: () => 'available' as const,
      offerAgentSetup: true,
      includeChatOnlyInstalled: true,
      openCodeDuplicate: sameV2
    }

    // Chat UI mode with Auto default: only opencode2 appears, never both or a setup row for opencode.
    expect(
      buildNewTabAgentMenuRows({
        ...baseArgs,
        settings: { agentDefaultSurface: 'chat', defaultTuiAgent: null }
      }).map((row) => [row.kind, row.agent])
    ).toEqual([
      ['chat', 'claude'],
      ['chat', 'opencode2']
    ])

    // Explicit saved default or active item on opencode keeps opencode and hides opencode2.
    expect(
      buildNewTabAgentMenuRows({
        ...baseArgs,
        settings: { agentDefaultSurface: 'chat', defaultTuiAgent: 'opencode' }
      }).map((row) => [row.kind, row.agent])
    ).toEqual([
      ['chat', 'opencode'],
      ['chat', 'claude']
    ])
    expect(
      buildNewTabAgentMenuRows({
        ...baseArgs,
        settings: { agentDefaultSurface: 'chat', defaultTuiAgent: null },
        openCodePreferred: 'opencode'
      }).map((row) => [row.kind, row.agent])
    ).toEqual([
      ['chat', 'claude'],
      ['chat', 'opencode']
    ])

    // Disabling opencode2 must leave opencode visible instead of collapsing opencode before filtering disabled agents.
    expect(
      buildNewTabAgentMenuRows({
        ...baseArgs,
        settings: {
          agentDefaultSurface: 'chat',
          defaultTuiAgent: null,
          disabledTuiAgents: ['opencode2']
        }
      }).map((row) => [row.kind, row.agent])
    ).toEqual([
      ['chat', 'claude'],
      ['chat', 'opencode']
    ])

    // Distinct V1 + V2 co-install keeps both visible.
    expect(
      buildNewTabAgentMenuRows({
        ...baseArgs,
        settings: { agentDefaultSurface: 'chat', defaultTuiAgent: null },
        openCodeDuplicate: { duplicate: false, major: null }
      }).map((row) => [row.kind, row.agent])
    ).toEqual([
      ['chat', 'claude'],
      ['chat', 'opencode2'],
      ['chat', 'opencode']
    ])
  })
})
