import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeSecureFile } from '../../shared/secure-storage/secure-file'
import type { AutomaticAccountSwitchCut } from '../providers/accounts/automatic-switch-adapter'
import type { AccountSwitchSettings } from '../providers/accounts/automatic-switch-reason'
import { createManagedDataSwitchAdapter } from './automatic-managed-data-account-switch'
import { ManagedDataAccountService } from './service'
import { ProfileSignInEvidenceStore } from './profile-sign-in-evidence'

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
    const evidence = new ProfileSignInEvidenceStore(root)
    for (const id of ids) {
      await evidence.note('devin', id, { signedIn: true }, 1)
    }
    const adapter = createManagedDataSwitchAdapter('devin', 'Devin', {
      settings: () => settings,
      saveState: (patch) => {
        settings = { ...settings, ...patch }
      },
      service: () => service,
      evidence: (key) => evidence.read(key),
      evidenceRevision: () => evidence.revision,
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
