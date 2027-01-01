import type { KeepChangesStatus } from '#shared/updater/keep-changes-update'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { NotificationCardStack } from '../../notifications/NotificationCardStack'
import { KeepChangesUpdateCard } from './KeepChangesUpdateCard'

const version = '1.4.329'
const source = { folder: '/updates/orca-1.4.329', checkout: '/projects/orca' }

const card = (status: KeepChangesStatus) =>
  defineFixture({
    width: 1280,
    store: {
      keepChangesUpdate: { status, previousVersion: null },
      keepChangesCardHidden: false
    },
    render: () => (
      <div className="h-[868px]">
        <NotificationCardStack>
          <KeepChangesUpdateCard />
        </NotificationCardStack>
      </div>
    )
  })

export const working = card({
  phase: 'working',
  version,
  step: 'applying',
  startedAt: Date.now() - 150_000
})
export const conflict = card({
  phase: 'conflict',
  version,
  change: 'Show seconds in the status bar clock',
  files: [
    'src/shared/status-bar/clock-format.ts',
    'src/renderer/src/components/status-bar/Clock.tsx'
  ],
  ...source
})
export const uncommitted = card({
  phase: 'stopped',
  version,
  problem: 'uncommitted-changes',
  details: ['src/renderer/src/components/status-bar/Clock.tsx']
})
export const buildFailed = card({
  phase: 'stopped',
  version,
  problem: 'build-failed',
  details: ["error TS2339: Property 'showSeconds' does not exist on type 'ClockFormat'."],
  logPath: '/updates/build.log',
  source
})
export const outdated = card({
  phase: 'stopped',
  version,
  problem: 'outdated',
  details: ['Add a compact tab bar', 'Remember the last search'],
  source
})
export const newerThanRelease = card({
  phase: 'stopped',
  version,
  problem: 'newer-than-release',
  details: ['691']
})
export const ready = card({
  phase: 'ready',
  version,
  changes: ['Show seconds in the status bar clock'],
  alreadyOfficial: ['Keep long pastes inline in browser launches']
})
export const switched = card({ phase: 'switched', version, wentBack: false })
