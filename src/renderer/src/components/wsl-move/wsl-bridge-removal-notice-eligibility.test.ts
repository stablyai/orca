import { describe, expect, it } from 'vitest'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import {
  wslBridgeDistroProjects,
  type WslBridgeMovePromptInput
} from './wsl-bridge-move-prompt-eligibility'
import {
  nextWslBridgeDistroRegistry,
  withWslBridgeRemovalDismissal,
  wslBridgeCardsMount,
  wslBridgeCardToShow,
  wslBridgeRemovalNotices,
  type WslBridgeRemovalNotice,
  type WslBridgeRemovalNoticeInput
} from './wsl-bridge-removal-notice-eligibility'

const record = (state: WslMoveOrchestratorRecord['state']): WslMoveOrchestratorRecord => ({
  distro: 'Ubuntu',
  state,
  attempts: 0,
  appVersion: '1',
  updatedAt: 0
})
const declined = record({ kind: 'parked', reason: 'declined', cause: 'not-asked' })
const registry = (wsl1: string[] = []): WslBridgeRemovalNoticeInput['registry'] => ({
  registered: new Set(['ubuntu', 'debian']),
  wsl1: new Set(wsl1)
})
const notice = (cohort: WslBridgeRemovalNotice['cohort']): WslBridgeRemovalNotice => ({
  distro: 'Ubuntu',
  key: `distro:ubuntu:${cohort}`,
  projects: 2,
  cohort
})

type Catalog = Pick<WslBridgeMovePromptInput, 'repos' | 'folders' | 'settings'>

function input({
  repos = [
    { id: 'r1', path: '\\\\wsl.localhost\\Ubuntu\\home\\u\\a' },
    { id: 'win', path: 'C:\\src\\c' }
  ],
  folders = [{ id: 'f1', folderPath: '\\\\wsl$\\Ubuntu\\home\\u\\notes' }],
  settings = { wslDriveLegacyGitRepoIds: [] },
  ...overrides
}: Partial<
  Omit<WslBridgeRemovalNoticeInput, 'distroProjects'> & Catalog
> = {}): WslBridgeRemovalNoticeInput {
  return {
    settingOn: true,
    bridgeOffline: false,
    acceptsNewWork: true,
    recordsLoaded: true,
    records: {},
    distroProjects: wslBridgeDistroProjects({ repos, folders, settings }),
    registry: registry(),
    dismissed: [],
    ...overrides
  }
}

describe('wslBridgeRemovalNotices', () => {
  it("warns a distro whose move prompt got Don't ask again, offering Move", () => {
    expect(wslBridgeRemovalNotices(input({ records: { ubuntu: declined } }))).toEqual([
      notice('declined')
    ])
  })

  it('warns every decline and a pending host Remove, which no prompt reaches again', () => {
    for (const state of [
      { kind: 'parked', reason: 'declined', cause: 'released-here' },
      { kind: 'parked', reason: 'declined', cause: 'removed' },
      { kind: 'parked', reason: 'removal-pending' }
    ] as const) {
      expect(wslBridgeRemovalNotices(input({ records: { ubuntu: record(state) } }))).toEqual([
        notice('declined')
      ])
    }
  })

  it("warns after a Restore that kept Don't ask again on a pending record", () => {
    const restored = { ...record({ kind: 'pending' }), answer: { choice: 'not-asked' as const } }
    expect(wslBridgeRemovalNotices(input({ records: { ubuntu: restored } }))).toEqual([
      notice('declined')
    ])
  })

  it("hides the Move… notice only while a move of a Don't ask again distro runs", () => {
    const answer = { choice: 'not-asked' as const }
    const running: WslMoveOrchestratorRecord['state'][] = [
      { kind: 'moving' },
      { kind: 'deferred', blockers: [], rechecks: 0 },
      { kind: 'waiting-for-host', migrationId: 'm' }
    ]
    for (const state of running) {
      const records = { ubuntu: { ...record(state), answer } }
      expect(wslBridgeRemovalNotices(input({ records }))).toEqual([])
    }
    // No automatic trigger starts an answered distro, so these stay put: leftovers keep the notice.
    const stuck: WslMoveOrchestratorRecord['state'][] = [
      { kind: 'backoff', nextAttemptAt: 1, reason: 'r' },
      { kind: 'done', migrationId: 'm' }
    ]
    for (const state of stuck) {
      const records = { ubuntu: { ...record(state), answer } }
      expect(wslBridgeRemovalNotices(input({ records }))).toEqual([notice('declined')])
    }
  })

  it('does not warn a distro the move prompt may still ask', () => {
    expect(wslBridgeRemovalNotices(input())).toEqual([])
    expect(
      wslBridgeRemovalNotices(
        input({ records: { ubuntu: record({ kind: 'parked', reason: 'not-now', until: 1 }) } })
      )
    ).toEqual([])
  })

  it('offers no Move while serve-only or before the records load', () => {
    expect(
      wslBridgeRemovalNotices(input({ records: { ubuntu: declined }, acceptsNewWork: false }))
    ).toEqual([])
    expect(
      wslBridgeRemovalNotices(input({ records: { ubuntu: declined }, recordsLoaded: false }))
    ).toEqual([])
  })

  it('warns bridge projects while the WSL hosts switch is off', () => {
    expect(wslBridgeRemovalNotices(input({ settingOn: false, acceptsNewWork: false }))).toEqual([
      notice('switch-off')
    ])
  })

  it('stays quiet with the switch off once the bridge is offline: a restart is the way back', () => {
    for (const wsl1 of [[], ['ubuntu']]) {
      expect(
        wslBridgeRemovalNotices(
          input({ settingOn: false, bridgeOffline: true, registry: registry(wsl1) })
        )
      ).toEqual([])
    }
  })

  it('gives WSL 1 distros the conversion first, whatever the switch says', () => {
    for (const settingOn of [true, false]) {
      expect(wslBridgeRemovalNotices(input({ registry: registry(['ubuntu']), settingOn }))).toEqual(
        [notice('wsl1')]
      )
    }
  })

  it('skips a distro the registry no longer lists, but not before the registry is read', () => {
    const gone = { registered: new Set(['debian']), wsl1: new Set<string>() }
    expect(wslBridgeRemovalNotices(input({ settingOn: false, registry: gone }))).toEqual([])
    expect(wslBridgeRemovalNotices(input({ settingOn: false, registry: null }))).toEqual([
      notice('switch-off')
    ])
  })

  it('mutes only the dismissed cohort of a distro', () => {
    const dismissed = ['distro:ubuntu:wsl1']
    expect(wslBridgeRemovalNotices(input({ registry: registry(['ubuntu']), dismissed }))).toEqual(
      []
    )
    // Converted to WSL 2 later: the switch-off card is a new next step, so it shows.
    expect(wslBridgeRemovalNotices(input({ settingOn: false, dismissed }))).toEqual([
      notice('switch-off')
    ])
    expect(
      wslBridgeRemovalNotices(
        input({ settingOn: false, dismissed: [...dismissed, 'distro:ubuntu:switch-off'] })
      )
    ).toEqual([])
  })

  it('counts every row the removal strands, even two that name the same folder', () => {
    const repos = [
      { id: 'dup', path: '\\\\wsl.localhost\\Ubuntu\\home\\u\\dup' },
      { id: 'dup-again', path: '\\\\wsl$\\ubuntu\\home\\u\\dup' }
    ]
    expect(
      wslBridgeRemovalNotices(input({ repos, folders: [], records: { ubuntu: declined } }))
    ).toEqual([notice('declined')])
  })

  it('ignores Windows-drive projects, which name no distro', () => {
    expect(
      wslBridgeRemovalNotices(
        input({ settingOn: false, repos: [{ id: 'win', path: 'C:\\src\\c' }], folders: [] })
      )
    ).toEqual([])
  })
})

describe('wslBridgeCardToShow', () => {
  it('shows one card: the first move prompt before any removal notice', () => {
    const prompts = [
      { distro: 'Ubuntu', projects: 1 },
      { distro: 'Debian', projects: 1 }
    ]
    expect(wslBridgeCardToShow(prompts, [notice('wsl1')])).toEqual({
      kind: 'prompt',
      prompt: prompts[0]
    })
    expect(wslBridgeCardToShow([], [notice('wsl1'), notice('declined')])).toEqual({
      kind: 'notice',
      notice: notice('wsl1')
    })
    expect(wslBridgeCardToShow([], [])).toBeNull()
  })
})

describe('wslBridgeCardsMount', () => {
  it('mounts only with WSL hosts available and their server files shipped', () => {
    expect(wslBridgeCardsMount({ hostsAvailable: true, serverFilesMissing: false })).toBe(true)
    expect(wslBridgeCardsMount({ hostsAvailable: false, serverFilesMissing: false })).toBe(false)
    expect(wslBridgeCardsMount({ hostsAvailable: true, serverFilesMissing: true })).toBe(false)
  })
})

describe('withWslBridgeRemovalDismissal', () => {
  it('saves a dismissal once', () => {
    expect(withWslBridgeRemovalDismissal(undefined, 'distro:ubuntu:wsl1')).toEqual([
      'distro:ubuntu:wsl1'
    ])
    expect(withWslBridgeRemovalDismissal(['distro:ubuntu:wsl1'], 'distro:ubuntu:wsl1')).toEqual([
      'distro:ubuntu:wsl1'
    ])
  })
})

describe('nextWslBridgeDistroRegistry', () => {
  it('keys registered and WSL 1 distros', () => {
    expect(
      nextWslBridgeDistroRegistry(null, [
        { name: 'Ubuntu', version: 1 },
        { name: 'Debian', version: null }
      ])
    ).toEqual({ registered: new Set(['ubuntu', 'debian']), wsl1: new Set(['ubuntu']) })
  })

  it('stays unknown on an empty or failed first read, so no notice hides as gone', () => {
    for (const read of [[], null]) {
      const next = nextWslBridgeDistroRegistry(null, read)
      expect(next).toBeNull()
      expect(wslBridgeRemovalNotices(input({ settingOn: false, registry: next }))).toEqual([
        notice('switch-off')
      ])
    }
  })

  it('keeps its identity when a re-read answers the same, so the cards memos hold', () => {
    const good = nextWslBridgeDistroRegistry(null, [
      { name: 'Ubuntu', version: 1 },
      { name: 'Debian', version: 2 }
    ])
    const same = [
      { name: 'debian', version: 2 as const },
      { name: 'ubuntu', version: 1 as const }
    ]
    expect(nextWslBridgeDistroRegistry(good, same)).toBe(good)
    const converted = [{ name: 'Ubuntu', version: 2 as const }, same[0]]
    expect(nextWslBridgeDistroRegistry(good, converted)).toEqual({
      registered: new Set(['ubuntu', 'debian']),
      wsl1: new Set()
    })
  })

  it('keeps the last good answer on an empty or failed re-read, so a WSL 1 card stays', () => {
    const good = registry(['ubuntu'])
    for (const read of [[], null]) {
      const next = nextWslBridgeDistroRegistry(good, read)
      expect(next).toBe(good)
      expect(wslBridgeRemovalNotices(input({ registry: next }))).toEqual([notice('wsl1')])
    }
  })
})
