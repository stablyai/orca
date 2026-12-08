import { describe, expect, it } from 'vitest'
import { ProviderRelayKeptState } from '../../daemon/provider-relay/provider-relay-kept-state'
import type { RelayedProviderChild } from '../../provider-relay/relayed-provider-child'
import {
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
    expect(spec?.note).toBe('tools=none readonly=none')
    // Adopted pre-fix daemons drop keep specs whose named arrays are all empty.
    expect(spec?.answers.length).toBeGreaterThan(0)

    const kept = new ProviderRelayKeptState()
    kept.configure(spec)
    kept.observeRequest('j:1', 1, 'initialize', '{"id":1,"method":"initialize","params":{}}')
    expect(kept.awaiting).toBe(false)

    const { launchNote } = kept.attachDetails(0)
    expect(launchNote).toBe('tools=none readonly=none')

    const sameTools = codexKeptLaunchOutgrown(fakeReattachedChild(launchNote), toolsKey)
    expect(await sameTools(false, async () => false)).toBeUndefined()

    const changedTools = codexKeptLaunchOutgrown(fakeReattachedChild(launchNote), 'other-key')
    expect(await changedTools(false, async () => false)).toBe(true)
  })

  it('owes a fresh agent across read-only enforcement, and holds sends while the kept one owes work', async () => {
    const toolsKey = await codexLaunchToolsKey(undefined)
    const writable = fakeReattachedChild(codexRelayKeepFor(toolsKey, null)?.note)
    const readOnly = fakeReattachedChild(codexRelayKeepFor(toolsKey, 'worker-readonly')?.note)
    const answer = (child: RelayedProviderChild, mode: 'worker-readonly' | null, owes: boolean) =>
      codexKeptLaunchOutgrown(child, toolsKey, undefined, mode)(false, async () => owes)

    expect(await answer(readOnly, 'worker-readonly', false)).toBeUndefined()
    expect(await answer(writable, 'worker-readonly', false)).toBe(true)
    expect(await answer(readOnly, null, false)).toBe(true)
    expect(await answer(writable, 'worker-readonly', true)).toBe('pending')
    expect(await answer(readOnly, null, true)).toBe('pending')
    // A tools-only change still lets a send join owed work.
    const toolsOnly = codexKeptLaunchOutgrown(writable, 'other-key', undefined, null)
    expect(await toolsOnly(false, async () => true)).toBe(false)
  })
})
