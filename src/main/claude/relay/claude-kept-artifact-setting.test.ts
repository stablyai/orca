import { describe, expect, it } from 'vitest'
import type { RelayedProviderChild } from '../../provider-relay/relayed-provider-child'
import { createClaudeSessionPublication } from '../structured/startup/claude-structured-session-publication'
import { claudeRelayKeepFor, keptClaudeArtifactDisabledBySetting } from './claude-relay-kept-mode'

function retained(note: string | undefined): boolean | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the parser reads only attachResult.launchNote.
  const child = { attachResult: { launchNote: note } } as unknown as RelayedProviderChild
  return keptClaudeArtifactDisabledBySetting(child)
}

function published(current: boolean, note: string | undefined, kept: boolean) {
  const connection = kept ? { kept: { artifactDisabledBySetting: retained(note) } } : {}
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: publication reads only the populated fields; no process runs.
  const input = {
    connection,
    launch: {
      artifactDisabledBySetting: current,
      providerSessionId: 'provider',
      continuesChain: false,
      resumeLeafUuid: null,
      resumesTranscript: false,
      account: 'managed',
      claudeConfigDir: '/fixture/claude',
      cwd: '/fixture',
      env: {},
      savedOptions: { options: [] }
    },
    request: { fence: 1, identity: {}, events: undefined },
    deps: {},
    leafUuid: null,
    prompts: {},
    translator: null,
    delivery: {},
    process: {},
    initialization: {
      proof: {},
      contextActivity: 0,
      onLateRefusal: () => {},
      startup: {},
      emit: () => {},
      naming: undefined
    }
  } as unknown as Parameters<typeof createClaudeSessionPublication>[0]
  return createClaudeSessionPublication(input).session.initialization.artifactDisabledBySetting
}

describe('Claude Artifacts choice across a retained process', () => {
  it('records and restores the original off and on choices, with legacy notes unknown', () => {
    expect(retained(claudeRelayKeepFor([], 'tools', true).note)).toBe(true)
    expect(retained(claudeRelayKeepFor([], 'tools', false).note)).toBe(false)
    expect(retained(claudeRelayKeepFor([], 'tools').note)).toBeUndefined()
    expect(retained('artifact-setting=invalid')).toBeUndefined()
  })

  it('publishes the retained choice through the session publication boundary', () => {
    const offNote = claudeRelayKeepFor([], 'tools', true).note
    const onNote = claudeRelayKeepFor([], 'tools', false).note
    expect(published(false, offNote, true)).toBe(true)
    expect(published(true, onNote, true)).toBeUndefined()
    expect(published(true, undefined, true)).toBeUndefined()
    expect(published(false, undefined, true)).toBeUndefined()
    expect(published(true, undefined, false)).toBe(true)
    expect(published(false, undefined, false)).toBeUndefined()
  })
})
