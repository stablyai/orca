import { describe, expect, it } from 'vitest'
import { ProviderRelayKeptState } from '../../daemon/provider-relay/provider-relay-kept-state'
import type { RelayedProviderChild } from '../../provider-relay/relayed-provider-child'
import {
  codexKeptLaunchOutgrown,
  codexLaunchToolsKey,
  codexRelayKeepFor
} from './codex-app-server-relay'

describe('codexRelayKeepFor launchNote round-trip', () => {
  it('preserves tools= launchNote through daemon kept state and avoids false outgrown retirement', async () => {
    const toolsKey = await codexLaunchToolsKey(undefined)
    expect(toolsKey).toBe('none')

    const keep = codexRelayKeepFor(toolsKey)
    expect(keep).toBeDefined()
    // Non-empty named entry keeps adopted daemons with the older keep-spec parser from dropping note.
    expect(keep!.answers.length).toBeGreaterThan(0)

    const keptState = new ProviderRelayKeptState()
    keptState.configure(keep)
    keptState.sendOnAttach = true
    const details = keptState.attachDetails(0)
    expect(details).toEqual({ launchNote: 'tools=none' })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: codexKeptLaunchOutgrown only reads attachResult and replayAcked when replayAcked returns true
    const child = {
      attachResult: details,
      replayAcked: () => true
    } as unknown as RelayedProviderChild

    const unchanged = codexKeptLaunchOutgrown(child, toolsKey)
    expect(await unchanged(false, async () => false)).toBeUndefined()

    const changed = codexKeptLaunchOutgrown(child, '0123456789abcdef')
    expect(await changed(false, async () => false)).toBe(true)
  })
})
