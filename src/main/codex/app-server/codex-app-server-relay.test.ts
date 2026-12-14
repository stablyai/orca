import { describe, expect, it } from 'vitest'
import { ProviderRelayKeptState } from '../../daemon/provider-relay/provider-relay-kept-state'
import type { RelayedProviderChild } from '../../provider-relay/relayed-provider-child'
import {
  codexConnectionRelay,
  codexKeptLaunchOutgrown,
  codexLaunchToolsKey,
  codexRelayKeepFor
} from './codex-app-server-relay'

function fakeReattachedChild(launchNote: string | undefined): RelayedProviderChild {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: codexKeptLaunchOutgrown reads only attachResult and replayAcked.
  return {
    attachResult: launchNote === undefined ? {} : { launchNote },
    replayAcked: () => true
  } as unknown as RelayedProviderChild
}

describe('codexRelayKeepFor launchNote round-trip', () => {
  it('survives keep-spec parsing (including pre-fix daemons) and avoids false outgrown retirement', async () => {
    const toolsKey = await codexLaunchToolsKey(undefined)
    expect(toolsKey).toBe('none')

    const spec = codexRelayKeepFor(toolsKey)
    expect(spec?.note).toBe('tools=none')
    // Adopted pre-fix daemons drop keep specs whose named arrays are all empty.
    expect(spec?.answers.length).toBeGreaterThan(0)

    const kept = new ProviderRelayKeptState()
    kept.configure(spec)
    kept.observeRequest('j:1', 1, 'initialize', '{"id":1,"method":"initialize","params":{}}')
    expect(kept.awaiting).toBe(false)

    const { launchNote } = kept.attachDetails(0)
    expect(launchNote).toBe('tools=none')

    const sameTools = codexKeptLaunchOutgrown(fakeReattachedChild(launchNote), toolsKey)
    expect(await sameTools(false, async () => false)).toBeUndefined()
    expect(await sameTools(false, async () => true, true)).toBe(false)
    expect(await sameTools(false, async () => false, true)).toBe(true)

    const changedTools = codexKeptLaunchOutgrown(fakeReattachedChild(launchNote), 'other-key')
    expect(await changedTools(false, async () => false)).toBe(true)
  })
})

describe('codexConnectionRelay', () => {
  it('exposes the child relayId on connection.relay so kept elicitations share a stable fence', () => {
    const relayed = codexConnectionRelay({
      child: {
        relayId: 'r-42000-stable-id',
        attachResult: null,
        handedOff: false,
        releaseOutput: () => {}
      },
      reattached: true
    })
    expect(relayed.relayId).toBe('r-42000-stable-id')

    const withoutId = codexConnectionRelay({
      child: {
        attachResult: null,
        handedOff: false,
        releaseOutput: () => {}
      },
      reattached: false
    })
    expect(withoutId.relayId).toBeUndefined()
  })
})
