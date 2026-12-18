import { describe, expect, it } from 'vitest'
import type { RuntimeClientEvent } from '../../../../shared/remote-runtime/session-graph/runtime-client-events'
import { publishSettingsChanges } from './runtime-settings-change-events'

describe('publishSettingsChanges', () => {
  it('publishes a durable change even when an unrelated notification saw it first', () => {
    let settings: Record<string, unknown> = { deleteOrcaChatsWithWorkspace: true, theme: 'dark' }
    let listener: (
      updates: Record<string, unknown>,
      next: Record<string, unknown>
    ) => void = () => {}
    const events: RuntimeClientEvent[] = []
    publishSettingsChanges(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test stub implements only the two methods publishSettingsChanges calls.
      {
        getSettings: () => settings,
        onSettingsChanged: (next) => {
          listener = next
          return () => {}
        }
      } as unknown as Parameters<typeof publishSettingsChanges>[0],
      (event) => events.push(event)
    )

    // The opt-out is live but still flushing when an unrelated setting notifies.
    settings = { deleteOrcaChatsWithWorkspace: false, theme: 'light' }
    listener({ theme: 'light' }, settings)
    listener({ deleteOrcaChatsWithWorkspace: false }, settings)

    expect(events).toEqual([
      { type: 'settingsChanged', keys: ['theme'] },
      { type: 'settingsChanged', keys: ['deleteOrcaChatsWithWorkspace'] }
    ])
  })
})
