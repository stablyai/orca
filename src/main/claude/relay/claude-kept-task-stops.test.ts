import { describe, expect, it } from 'vitest'
import type { RelayedProviderChild } from '../../provider-relay/relayed-provider-child'
import { claudeKeptLaunchSparesTasks, claudeRelayKeepFor } from './claude-relay-kept-mode'

function reattachedWith(note: string | undefined): RelayedProviderChild {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reader uses only attachResult
  return { attachResult: { kept: [], launchNote: note } } as unknown as RelayedProviderChild
}

describe('a kept Claude agent and per-task stops', () => {
  it('spares tasks only when the launch that spawned it declared per-task stops', () => {
    const declared = claudeRelayKeepFor(['--permission-mode=default'], 'abc', true).note
    const undeclared = claudeRelayKeepFor(['--permission-mode=default'], 'abc').note
    expect(claudeKeptLaunchSparesTasks(reattachedWith(declared))).toBe(true)
    expect(claudeKeptLaunchSparesTasks(reattachedWith(undeclared))).toBe(false)
    // An agent kept from a build that noted nothing still ends its tasks on interrupt.
    expect(claudeKeptLaunchSparesTasks(reattachedWith(undefined))).toBe(false)
  })
})
