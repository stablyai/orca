import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { AntigravityAgyCliRow } from './AntigravityAgyCliRow'

const frame = (installed: boolean) => (
  <div className="px-5">
    <AntigravityAgyCliRow
      owner={{ kind: 'local' }}
      installed={installed}
      checking={false}
      onCheckAgain={() => {}}
    />
  </div>
)

export const notInstalled = defineFixture({ width: 640, render: () => frame(false) })

export const updateAvailable = defineFixture({
  width: 640,
  store: {
    agentCliUpdates: new Map([
      [
        '',
        {
          updates: [
            {
              agent: 'antigravity',
              installedVersion: '1.5.4',
              latestVersion: '1.6.2',
              command: 'agy update',
              runnable: true
            }
          ],
          runs: {}
        }
      ]
    ])
  },
  render: () => frame(true)
})

const lost = {
  phase: 'failed',
  attempt: 1,
  unknown: true,
  targetVersion: '1.6.2',
  output:
    "Orca did not receive this update's result. The host no longer offers an update, but that does not confirm it finished: the CLI may be current, missing or unreadable.",
  finishedAt: 1
} as const

/** An unconfirmed update with no offer left: the row stays, with its details and a read-only Check. */
export const recoveringNoOffer = defineFixture({
  width: 640,
  store: { agentCliUpdates: new Map([['', { updates: [], runs: { antigravity: lost } }]]) },
  render: () => frame(true)
})

/** A blocked update beside a manual-only offer: Check, never another update. */
export const recoveringBlockedManual = defineFixture({
  width: 640,
  store: {
    agentCliUpdates: new Map([
      [
        '',
        {
          updates: [
            {
              agent: 'antigravity',
              installedVersion: '1.5.4',
              latestVersion: '1.6.2',
              command: 'agy update',
              runnable: false
            }
          ],
          runs: {
            antigravity: {
              phase: 'failed',
              attempt: 2,
              blocked: true,
              output: 'The updater process could not be verified as stopped.',
              finishedAt: 1
            }
          }
        }
      ]
    ])
  },
  render: () => frame(true)
})
