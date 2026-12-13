import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import {
  getProfileSignInEvidence,
  launchDataHome,
  noteProfileSignedOut,
  noteProfileTurnSucceeded,
  profileOfHome,
  profileSignedIn,
  ProfileSignInEvidenceStore
} from './profile-sign-in-evidence'

const ID = '11111111-1111-4111-8111-111111111111'
let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-profile-evidence-'))
  setAppEnvironment({
    getPath: () => root,
    getAppPath: () => '/app',
    getVersion: () => '0.0.0',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const profiles = () => join(root, 'managed-data-accounts')

// Saving the evidence file writes owner-only data, which needs the Windows ACL addon CI lacks.
describe.skipIf(process.platform === 'win32')('saved profile sign-in evidence', () => {
  it('records a good turn on a profile and clears it when a chat there is not signed in', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the recorder reads only provider, model and launched account.
    const record = {
      provider: 'opencode2',
      options: { model: 'anthropic/model' },
      launchedAccount: {
        fence: 1,
        accountHome: { kind: 'opencode', locator: { kind: 'managed', managedProfileId: ID } }
      }
    } as unknown as AgentSessionRecord
    const seen = async () => (await getProfileSignInEvidence().read('opencode'))[ID]

    noteProfileTurnSucceeded(record)
    await vi.waitFor(async () => expect(profileSignedIn(await seen())).toBe(true))
    expect((await seen())?.integrations).toEqual(['anthropic'])

    noteProfileSignedOut('opencode', { XDG_DATA_HOME: join(profiles(), 'opencode', ID, 'data') })
    await vi.waitFor(async () => expect(profileSignedIn(await seen())).toBe(false))
  })

  it('loads what was saved before a restart ahead of the first read, and saves only changes', async () => {
    const before = new ProfileSignInEvidenceStore(profiles())
    await before.note('devin', ID, { signedIn: true }, 1)
    const revision = before.revision
    await before.note('devin', ID, { signedIn: true }, 2)
    expect(before.revision).toBe(revision)

    const after = new ProfileSignInEvidenceStore(profiles())
    expect(profileSignedIn((await after.read('devin'))[ID])).toBe(true)
  })
})

describe('profile from a launch', () => {
  it('names the profile from its home alone, and Devin on Windows from APPDATA', () => {
    const root = profiles()
    expect(
      profileOfHome(
        'opencode',
        { kind: 'opencode', locator: { kind: 'managed', managedProfileId: ID } },
        root
      )
    ).toBe(ID)
    expect(
      profileOfHome(
        'devin',
        { variable: 'XDG_DATA_HOME', path: join(root, 'devin', ID, 'data') },
        root
      )
    ).toBe(ID)
    expect(
      profileOfHome('devin', { variable: 'XDG_DATA_HOME', path: join(root, 'elsewhere') }, root)
    ).toBeUndefined()
    const env = { XDG_DATA_HOME: '/inherited/share', APPDATA: '/profile/data' }
    expect(launchDataHome('devin', env, 'win32')).toBe('/profile/data')
    expect(launchDataHome('devin', env, 'linux')).toBe('/inherited/share')
  })
})
