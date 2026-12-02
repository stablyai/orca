import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createRestTestRig,
  foundRestTestChat
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-rest-test-rig.test-fixture'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { WslProviderCloseProofs } from '../../../provider-process/wsl-provider-close-proof'
import { providerCloseWorkloadScope } from '../../../provider-process/provider-workload-exit'
import { structuredAgentSessionTabId } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { seedTestAgentSessionRecordStore } from '../records/agent-session-record-store-persistence.test-fixture'
import { settleStructuredAgentSessionWslStop } from './structured-agent-session-wsl-stop'

const FIXTURE_TIMESTAMP = 1_700_000_000_000

it.each([
  [10, 100],
  [10, 1_000],
  [100, 100],
  [100, 1_000],
  [1, null]
])(
  'closes %i WSL chats with %s visible tabs without a full inventory',
  async (chats, tabs) => {
    const rig = await createRestTestRig({ idleSweep: { intervalMs: 60_000 } }, async (root) => {
      if (tabs === null) {
        return
      }
      const existing = Array.from(
        { length: tabs - Math.ceil(chats / 2) },
        (_, i) => `saved-chat-${i}`
      )
      await seedTestAgentSessionRecordStore(root, {
        records: existing.map((sessionId) =>
          agentSessionRecordFixture({
            sessionId,
            createdAt: FIXTURE_TIMESTAMP,
            updatedAt: FIXTURE_TIMESTAMP
          })
        ),
        sessionTabs: existing.map((sessionId) => ({
          tabId: structuredAgentSessionTabId(sessionId),
          sessionId
        }))
      })
    })
    setStructuredAgentSessionHost(rig.host)
    try {
      const ids = Array.from({ length: chats }, (_, i) => `closing-${i}`)
      for (const [i, sessionId] of ids.entries()) {
        await foundRestTestChat(rig, { sessionId, visible: tabs === null ? null : i % 2 === 0 })
      }
      expect(rig.host.loadedSessionIds()).toHaveLength(chats)
      const tabIndex = rig.store.getVisibleSessionTabIndex()
      expect(tabIndex.present).toBe(tabs !== null)
      expect(tabIndex.sessionIds).toHaveLength(tabs ?? 0)
      const inventories = vi.spyOn(rig.store, 'getVisibleSessionTabIndex')
      const pointDecisions = vi.spyOn(rig.store, 'isSessionTabRetired')
      rig.adapter.closeSession.mockImplementation(async (id) => {
        // The first tab changes while its close is awaiting the provider.
        if (tabs !== null && id === ids[0]) {
          await rig.store.setSessionTabVisibility(id, false)
        }
        providerCloseWorkloadScope.getStore()?.(() => true)
        return true
      })
      const proofs = new WslProviderCloseProofs(
        join(rig.root, 'provider-close'),
        () => '4429f5cd-7db1-4534-8c4b-aa2d23e1c511:10'
      )
      expect(
        await settleStructuredAgentSessionWslStop(undefined, () => true, 'runtime', proofs)
      ).toBe(0)
      expect(inventories.mock.calls.length).toBe(0)
      expect(pointDecisions.mock.calls.length).toBeLessThanOrEqual(12 * chats)
      expect(new Set(pointDecisions.mock.calls.flat())).toEqual(new Set(ids))
      expect(rig.host.loadedSessionIds()).toHaveLength(0)
      for (const [i, id] of ids.entries()) {
        expect(Boolean(rig.host.readStatusSummary(id))).toBe(
          tabs === null || (i > 0 && i % 2 === 0)
        )
      }
    } finally {
      setStructuredAgentSessionHost(null)
      await rig.dispose()
    }
  },
  45_000
)
