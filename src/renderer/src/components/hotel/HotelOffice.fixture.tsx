// SYNTHETIC data only: invented residents and mail for layout, scale and visual checks of the office.
import { defineFixture } from '../../component-fixtures/component-fixture'
import { HotelOffice } from './HotelOffice'
import type { HotelResident, HotelState, HotelStateReason } from './model/hotel-residents'
import type { HotelHostInfo } from './model/hotel-inventory'
import { addHotelMail, EMPTY_HOTEL_MAIL, type HotelMailState } from './model/hotel-mail'
import { assignHotelSeats } from './model/hotel-seating'
import { EMPTY_HOTEL_SEATING } from '../../../../shared/hotel/hotel-seating-state'

const PROJECTS = [
  'orca',
  'billing-api',
  'design-system',
  'mobile',
  'docs-site',
  'infra',
  'data-pipeline',
  'search'
]
const WORKTREES = ['main', 'feat/onboarding', 'fix/flaky-tests', 'chore/deps']
const NAMES = [
  'Ada',
  'Grace',
  'Linus',
  'Margaret',
  'Alan',
  'Barbara',
  'Ken',
  'Radia',
  'Edsger',
  'Frances',
  'Dennis',
  'Hedy'
]
const STATES: [HotelState, HotelStateReason][] = [
  ['working', 'working'],
  ['working', 'working'],
  ['working', 'background-work'],
  ['idle', 'finished-turn'],
  ['needs-you', 'awaiting-input'],
  ['waiting-external', 'background-wait'],
  ['unknown', 'stale'],
  ['idle', 'finished-turn'],
  ['working', 'working'],
  ['needs-you', 'blocked']
]

const HOSTS = new Map<string, HotelHostInfo>([
  ['local', { id: 'local', label: 'This computer', available: true }],
  ['runtime:studio', { id: 'runtime:studio', label: 'Studio Mac', available: true }],
  ['runtime:lab', { id: 'runtime:lab', label: 'Lab server', available: false }]
])

function synthetic(count: number): HotelResident[] {
  const residents: HotelResident[] = []
  for (let i = 0; i < count; i += 1) {
    const project = PROJECTS[i % PROJECTS.length]
    const hostId = i % 9 === 4 ? 'runtime:studio' : i % 17 === 8 ? 'runtime:lab' : 'local'
    const worktree = WORKTREES[(i * 7) % WORKTREES.length]
    const [state, reason] =
      hostId === 'runtime:lab' ? (['unknown', 'disconnected'] as const) : STATES[i % STATES.length]
    const bot =
      i % 11 === 3
        ? { id: 'bot-release', name: 'Release Bot', color: '#f4c4cf' }
        : i % 13 === 6
          ? { id: 'bot-review', name: 'Reviewer', color: '#c5dfb5' }
          : undefined
    const key = `${hostId}|session:s${i}`
    const name = `${NAMES[i % NAMES.length]} ${Math.floor(i / NAMES.length) + 1}`
    const session: HotelResident = {
      key,
      kind: 'session',
      hostId,
      name,
      fullName: name,
      state,
      reason,
      task: `Synthetic task ${i}: ${['tidy the build', 'write the migration', 'review the PR', 'fix the flaky test'][i % 4]}`,
      agentType: ['claude', 'codex', 'gemini'][i % 3],
      projectId: project,
      projectName: project,
      worktreeId: `${project}/${worktree}`,
      worktreeName: worktree,
      workspaceKind: 'worktree',
      ...(bot ? { bot } : {}),
      paneCount: i % 15 === 0 ? 2 : 1,
      reveal: {
        worktreeId: `${project}/${worktree}`,
        tabId: `t${i}`,
        leafId: null,
        executionHostId: hostId
      },
      addresses: { orcaSessionIds: [`s${i}`], terminalHandles: [], paneKeys: [] },
      ...(hostId === 'runtime:lab' ? { retainedSince: 0 } : {})
    }
    residents.push(session)
    if (i % 12 === 0 && hostId === 'local') {
      residents.push({
        ...session,
        key: `${key}|sub:tests`,
        kind: 'subagent',
        name: `${name} · tests`,
        fullName: `${name} · tests`,
        state: 'working',
        reason: 'working',
        task: null,
        parentKey: key,
        paneCount: 1,
        addresses: { orcaSessionIds: [], terminalHandles: [], paneKeys: [] }
      })
    }
  }
  return residents.slice(0, count)
}

function population(count: number): {
  residents: HotelResident[]
  seating: ReturnType<typeof assignHotelSeats>
  zoneNames: Map<string, string>
} {
  const residents = synthetic(count)
  const seating = assignHotelSeats(
    EMPTY_HOTEL_SEATING,
    residents.map((resident) => ({
      key: resident.key,
      zone: `${resident.hostId}|${resident.projectId}`,
      cluster: `${resident.hostId}|${resident.worktreeId}`,
      ...(resident.parentKey ? { parentKey: resident.parentKey } : {})
    })),
    0
  )
  const zoneNames = new Map(
    residents.map((resident) => [
      `${resident.hostId}|${resident.projectId}`,
      resident.hostId === 'local'
        ? resident.projectName
        : `${resident.projectName} · ${HOSTS.get(resident.hostId)?.label}`
    ])
  )
  return { residents, seating, zoneNames }
}

function mailBetween(residents: HotelResident[]): HotelMailState {
  const now = Date.now()
  let mail = EMPTY_HOTEL_MAIL
  const pairs: [number, number, number][] = [
    [0, 1, 3],
    [2, 9, 1],
    [5, -1, 1]
  ]
  let id = 0
  for (const [from, to, count] of pairs) {
    for (let n = 0; n < count; n += 1) {
      id += 1
      const sender = residents[from]
      const recipient = to >= 0 ? residents[to] : undefined
      mail = addHotelMail(mail, {
        hostId: 'local',
        message: {
          id: `m${id}`,
          sequence: id,
          type: n === 0 ? 'dispatch' : 'status',
          from: { address: `orca_session_id:${sender.addresses.orcaSessionIds[0]}` },
          to: {
            address: recipient
              ? `orca_session_id:${recipient.addresses.orcaSessionIds[0]}`
              : 'dispatch:remote'
          },
          subject: `Synthetic update ${id}`,
          body: 'Synthetic body: tests are green on the branch; moving to review next.',
          storedAt: new Date(now).toISOString()
        },
        from: { residentKey: sender.key, address: 'synthetic' },
        to: recipient
          ? { residentKey: recipient.key, address: 'synthetic' }
          : { address: 'dispatch:remote', elsewhere: true },
        now
      })
    }
  }
  return mail
}

function Office({ count, reduced }: { count: number; reduced?: boolean }): React.JSX.Element {
  const { residents, seating, zoneNames } = population(count)
  return (
    <div style={{ width: 1280, height: 760, position: 'relative' }} data-hotel-fixture="synthetic">
      <HotelOffice
        residents={residents}
        hosts={HOSTS}
        seating={seating}
        zoneNames={zoneNames}
        asleep={0}
        mail={count > 0 ? mailBetween(residents) : EMPTY_HOTEL_MAIL}
        mailStatus={new Map([['runtime:studio', 'unsupported']])}
        running
        prefersReducedMotion={reduced === true}
        onOpenConversation={() => {}}
      />
    </div>
  )
}

// SYNTHETIC: 100 invented residents across 8 projects and 3 computers (one unreachable).
export const synthetic100 = defineFixture({ width: 1280, render: () => <Office count={100} /> })

// SYNTHETIC: a small office, reduced motion, with a resident's card open.
export const syntheticSmallCard = defineFixture({
  width: 1280,
  render: () => <Office count={14} reduced />,
  interact: async (frame) => {
    const canvas = frame.querySelector('canvas')
    if (!canvas) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 300))
    const zoomIn = frame.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]')
    zoomIn?.click()
    const locate = [...frame.querySelectorAll('button')].find((button) =>
      button.textContent?.startsWith('Find who needs you')
    )
    locate?.click()
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
})

// An empty office.
export const empty = defineFixture({ width: 1280, render: () => <Office count={0} /> })
