// Sharing follows the signed-in account's `bots.teamSharing` flag, read through the real session
// capabilities: off (no flag, signed out, before sign-in loads) nothing of it reads, lists, holds the
// connector or takes a share delivery, and what is stored stays as it was; it turns on and off live.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDefaultLocalOrcaProfile } from '../../../shared/orca-profiles/orca-profiles'
import { ORCA_CLOUD_TEAM_SHARING_FLAG } from '../../../shared/orca-profiles/orca-cloud-capabilities'
import {
  initializeActiveTeamProfile,
  observeActiveTeamSession
} from '../../orca-profiles/cloud-auth/active-team-capabilities'
import { newSharedBotHostEntry, SharedBotHostStore } from '../shared-with-me/shared-bot-host-store'
import { teamSharingOn } from './team-sharing-switch'
import { keptSharedHostRegistry } from '../shared-with-me/shared-bot-host-key'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      handlers.set(channel, handler),
    removeHandler: (channel: string) => handlers.delete(channel)
  },
  BrowserWindow: { getAllWindows: () => [] }
}))

const identity = {
  userId: 'user_a',
  cloudProfileId: 'cloud_a',
  email: 'a@example.test',
  linkedAt: 1
}
const profile = { ...createDefaultLocalOrcaProfile(1), cloud: identity }

/** The signed-in session as Orca Cloud last gave it, with the sharing flag `on`. */
function session(on: boolean) {
  return {
    accessToken: 'access',
    refreshToken: 'refresh',
    expiresAt: 2,
    identity,
    capabilities: { flags: { [ORCA_CLOUD_TEAM_SHARING_FLAG]: on }, refreshedAt: 1 }
  }
}

/** Sets the flag as a refreshed session does, and lets its listeners hear it. */
async function flag(on: boolean | null): Promise<void> {
  observeActiveTeamSession('/orca', profile.id, on === null ? undefined : session(on))
  await Promise.resolve()
}

let testSwitch: string | undefined
const dirs: string[] = []
beforeEach(() => {
  testSwitch = process.env.ORCA_TEST_TEAM_SHARING
  delete process.env.ORCA_TEST_TEAM_SHARING
  initializeActiveTeamProfile('/orca', profile)
})
afterEach(async () => {
  await flag(null)
  if (testSwitch !== undefined) {
    process.env.ORCA_TEST_TEAM_SHARING = testSwitch
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('is never on by the test switch in a packaged build', () => {
  // The environment slot as it was, put back after: a test process may have none installed.
  const slot = Symbol.for('orca.host.appEnvironment')
  const before = Object.getOwnPropertyDescriptor(globalThis, slot)
  process.env.ORCA_TEST_TEAM_SHARING = '1'
  try {
    expect(teamSharingOn()).toBe(true)
    setAppEnvironment({
      getPath: () => tmpdir(),
      getAppPath: () => tmpdir(),
      getVersion: () => '0.0.0',
      isPackaged: () => true,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    expect(teamSharingOn()).toBe(false)
  } finally {
    Object.defineProperty(
      globalThis,
      slot,
      before ?? { value: undefined, writable: true, configurable: true }
    )
    delete process.env.ORCA_TEST_TEAM_SHARING
  }
})

it('keeps every removed host’s cleanup while off: no kept share is none, and a kept one stays kept', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'team-sharing-kept-'))
  dirs.push(dir)
  const store = new SharedBotHostStore(dir)
  await store.load()
  const registry = keptSharedHostRegistry(
    store,
    () => [],
    () => store.load(),
    teamSharingOn
  )
  // A regular user's: nothing kept, so every other removed paired server is cleaned up.
  expect(registry.keptEnvironmentIds()).toEqual([])
  const entry = newSharedBotHostEntry({
    shareId: 'share-1',
    botId: 'bot-1',
    botName: 'Ivy',
    ownerName: 'Jo Kim'
  })
  store.put(entry)
  // Off, a kept share's saved state survives, and nothing of it is reached.
  expect(registry.keptEnvironmentIds()).toEqual([entry.environmentId])
  expect(registry.environmentIds()).toEqual([])
  expect(registry.host(entry.environmentId)).toBeNull()
  await store.flushed()
})
