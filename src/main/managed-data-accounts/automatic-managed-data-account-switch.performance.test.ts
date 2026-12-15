import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeSecureFile } from '../../shared/secure-storage/secure-file'
import type { AutomaticAccountSwitchCut } from '../providers/accounts/automatic-switch-adapter'
import type { AccountSwitchSettings } from '../providers/accounts/automatic-switch-reason'
import { createManagedDataSwitchAdapter } from './automatic-managed-data-account-switch'
import { getManagedDataAccountService, ManagedDataAccountService } from './service'
import { noteProfileSignIn } from './profile-sign-in-marks'
import { setAppEnvironment } from '../../shared/app-lifecycle/app-environment'

// Guards #65752: the usage-limit sweep re-read the saved profile list per sweep, per chat and per profile.
const NOW = 1_800_000_000_000
const PROFILES = 10
const CHATS = 10
let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-data-account-switch-perf-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

// Selecting a profile writes owner-only metadata, which needs the Windows ACL addon CI lacks.
it.skipIf(process.platform === 'win32')(
  'reads the profile list once per switch pass and never for the sweep stamp',
  async () => {
    const ids = Array.from(
      { length: PROFILES },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
    )
    for (const id of ids) {
      mkdirSync(join(root, 'devin', id, 'data'), { recursive: true })
    }
    writeSecureFile(
      join(root, 'devin', 'accounts.json'),
      JSON.stringify({
        accounts: ids.map((id, i) => ({ id, label: id, integrations: ['devin'], createdAt: i })),
        activeAccountId: ids[0]
      })
    )
    const service = new ManagedDataAccountService(root)
    // Its startup cleanup reads the list once per provider; count only after it settles.
    await new Promise((resolve) => setTimeout(resolve, 0))
    // Count on the instance itself, so the service's own internal reads are counted too.
    const counts = { list: 0, environmentForAccount: 0 }
    const list = service.list.bind(service)
    const environmentForAccount = service.environmentForAccount.bind(service)
    service.list = (...args) => {
      counts.list += 1
      return list(...args)
    }
    service.environmentForAccount = (...args) => {
      counts.environmentForAccount += 1
      return environmentForAccount(...args)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the adapter reads only the switch fields set here.
    let settings = { automaticAccountSwitching: true } as AccountSwitchSettings
    const adapter = createManagedDataSwitchAdapter('devin', 'Devin', {
      settings: () => settings,
      saveState: (patch) => {
        settings = { ...settings, ...patch }
      },
      service: () => service,
      stateKey: (_now, extra) => extra,
      now: () => NOW
    })
    const cuts: AutomaticAccountSwitchCut[] = Array.from({ length: CHATS }, (_, i) => ({
      id: `chat-${i}`,
      cut: {
        turnItemId: `turn-${i}`,
        resetsAt: NOW + 60_000,
        turnEndedAt: NOW - 1,
        chain: 0,
        fence: 1
      },
      home: { variable: 'XDG_DATA_HOME', path: join(root, 'devin', ids[i % 2], 'data') }
    }))

    adapter.stateKey(NOW)
    adapter.stateKey(NOW)
    expect(counts).toEqual({ list: 0, environmentForAccount: 0 })

    await adapter.switch({
      provider: 'devin',
      hostId: 'local',
      cuts,
      isCurrent: () => true,
      commitAtCut: (_cut, run) => run()
    })

    // One read for the pass, two inside the selection itself; none per chat or per profile.
    expect(counts.list).toBe(3)
    expect(counts.environmentForAccount).toBe(PROFILES)
  }
)

// Guards #65752: every signed-in OpenCode or Devin chat open re-read the profile list and checked
// every profile folder on the main thread.
it.skipIf(process.platform === 'win32')(
  'reads the profile list at most once for any number of signed-in chat opens',
  () => {
    const ids = Array.from(
      { length: PROFILES },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
    )
    const profilesRoot = join(root, 'managed-data-accounts')
    for (const id of ids) {
      mkdirSync(join(profilesRoot, 'opencode', id, 'data'), { recursive: true })
    }
    writeSecureFile(
      join(profilesRoot, 'opencode', 'accounts.json'),
      JSON.stringify({
        accounts: ids.map((id, i) => ({ id, label: id, integrations: [], createdAt: i })),
        activeAccountId: ids[0]
      })
    )
    setAppEnvironment({
      getPath: () => root,
      getAppPath: () => '/app',
      getVersion: () => '0.0.0',
      isPackaged: () => false,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    const service = getManagedDataAccountService()
    let reads = 0
    const list = service.list.bind(service)
    service.list = (...args) => {
      reads += 1
      return list(...args)
    }

    for (let open = 0; open < CHATS * PROFILES; open++) {
      const id = ids[open % PROFILES]
      noteProfileSignIn(
        'opencode',
        { XDG_DATA_HOME: join(profilesRoot, 'opencode', id, 'data') },
        true
      )
    }

    expect(reads).toBe(1)
  }
)

it.skipIf(process.platform === 'win32')(
  'recovers from persisted state without entering the synchronous roster reader and preserves a queued manual pick',
  async () => {
    const service = new ManagedDataAccountService(root)
    const ids = [
      '00000000-0000-4000-8000-000000000001',
      '00000000-0000-4000-8000-000000000002',
      '00000000-0000-4000-8000-000000000003'
    ]
    for (const id of ids) {
      mkdirSync(join(root, 'opencode', id), { recursive: true })
    }
    writeSecureFile(
      join(root, 'opencode', 'accounts.json'),
      JSON.stringify({
        accounts: ids.map((id) => ({ id, label: id, createdAt: NOW, integrations: [] })),
        activeAccountId: ids[1]
      })
    )
    const read = service.list.bind(service)
    service.list = () => {
      throw new Error('Synchronous roster read during recovery')
    }
    await service.recoverOpenCode((state) => state.accounts[0].id)
    expect(read('opencode').activeAccountId).toBe(ids[0])
    service.list = read
    const published: string[] = []
    service.onChanged(() => published.push(read('opencode').activeAccountId!))
    await Promise.all([service.recoverOpenCode(() => ids[1]), service.select('opencode', ids[2])])
    expect(published).toEqual([ids[2]])
  }
)
