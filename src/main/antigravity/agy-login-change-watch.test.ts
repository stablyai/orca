import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as AppEnvironment from '../../shared/app-lifecycle/app-environment'
import { AGY_HOST_SELECTION } from './agy-account-selection'
import {
  agyDirectLoginRevision,
  resetAgyDirectLoginRevisionForTesting
} from './agy-direct-login-revision'
import { antigravityChatSignIn } from './antigravity-chat-account'
import { antigravityHostCatalogFingerprints } from './antigravity-host-acp'
import { agentModelCatalogStore } from '../native-chat/agent-model-catalog/agent-model-catalog-store'
import { AgentModelCatalogUnavailableError } from '../native-chat/agent-model-catalog/agent-model-catalog-unavailable'

const state = vi.hoisted(() => ({ home: '' }))

vi.mock('../../shared/app-lifecycle/app-environment', async (original) => {
  const actual = await original<typeof AppEnvironment>()
  return {
    ...actual,
    getAppEnvironment: () => ({
      ...actual.getAppEnvironment(),
      getPath: (name: string) =>
        name === 'home' ? state.home : actual.getAppEnvironment().getPath(name as never)
    })
  }
})

vi.mock('./native-file-credentials', async (original) => ({
  ...(await original<object>()),
  forcesAntigravityFileStore: () => true
}))

const { followAgyLoginChanges } = await import('./agy-login-change-watch')

const tokenPayload = (args: {
  accessToken: string
  refreshToken: string
  subject?: string
}): string => {
  const idToken = args.subject
    ? `eyJhbGciOiJub25lIn0.${Buffer.from(
        JSON.stringify({
          iss: 'https://accounts.google.com',
          sub: args.subject,
          email: `${args.subject}@example.com`,
          email_verified: true
        })
      ).toString('base64url')}.sig`
    : undefined
  return JSON.stringify({
    auth_method: 'oauth-personal',
    ...(idToken ? { id_token: idToken } : {}),
    token: {
      access_token: args.accessToken,
      refresh_token: args.refreshToken,
      expiry: '2099-01-01T00:00:00Z'
    }
  })
}

let tempHome = ''

beforeEach(async () => {
  tempHome = await mkdtemp(join(tmpdir(), 'agy-login-watch-'))
  state.home = tempHome
  await mkdir(join(tempHome, '.gemini', 'antigravity-cli'), { recursive: true })
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  resetAgyDirectLoginRevisionForTesting()
})

afterEach(async () => {
  resetAgyDirectLoginRevisionForTesting()
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  if (tempHome) {
    await rm(tempHome, { recursive: true, force: true })
    tempHome = ''
  }
})

it('treats an external agy account switch as a direct login change, but ignores token refreshes and logout', async () => {
  const tokenPath = join(tempHome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
  await writeFile(
    tokenPath,
    tokenPayload({ accessToken: 'tok-1', refreshToken: 'ref-a', subject: 'acct-a' })
  )

  const revisions: number[] = []
  const follow = followAgyLoginChanges((rev) => revisions.push(rev))
  try {
    await follow.ready
    const [hostFingerprint] = antigravityHostCatalogFingerprints(tempHome)
    agentModelCatalogStore.probeFailed(
      hostFingerprint!,
      'antigravity',
      new AgentModelCatalogUnavailableError({ reason: 'notSignedIn' })
    )
    const signInBefore = antigravityChatSignIn.get().revision

    // Token refresh keeps the same refresh_token (even when id_token is omitted): notifies Settings
    // followers without bumping directLoginRevision or releasing usage-limit holds.
    await writeFile(tokenPath, tokenPayload({ accessToken: 'tok-2', refreshToken: 'ref-a' }))
    await vi.waitFor(() => expect(revisions.length).toBeGreaterThanOrEqual(1), { timeout: 3_000 })
    expect(agyDirectLoginRevision()).toBe(0)
    expect(antigravityChatSignIn.get().revision).toBe(signInBefore)

    // Switching to another Google account writes a new refresh_token: advances directLoginRevision,
    // bumps antigravityChatSignIn, and clears stale notSignedIn catalog failures.
    const countAfterRefresh = revisions.length
    await writeFile(
      tokenPath,
      tokenPayload({ accessToken: 'tok-3', refreshToken: 'ref-b', subject: 'acct-b' })
    )
    await vi.waitFor(() => expect(revisions.length).toBeGreaterThan(countAfterRefresh), {
      timeout: 3_000
    })
    expect(agyDirectLoginRevision()).toBe(1)
    expect(antigravityChatSignIn.get().revision).toBeGreaterThan(signInBefore)
    expect(agentModelCatalogStore.failure(hostFingerprint!)).toBeNull()

    // Logout removes the token file: notifies Settings followers without bumping directLoginRevision.
    const countAfterSwitch = revisions.length
    await rm(tokenPath)
    await vi.waitFor(() => expect(revisions.length).toBeGreaterThan(countAfterSwitch), {
      timeout: 3_000
    })
    expect(agyDirectLoginRevision()).toBe(1)
  } finally {
    follow.release()
  }
})

it('does not bump directLoginRevision for external writes while an Orca saved account is selected', async () => {
  AGY_HOST_SELECTION.note({
    selectedAccountId: 'saved-1',
    accounts: [{ id: 'saved-1', email: 'saved@example.com' }]
  })
  const tokenPath = join(tempHome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
  await writeFile(
    tokenPath,
    tokenPayload({ accessToken: 'tok-1', refreshToken: 'ref-a', subject: 'acct-a' })
  )

  const revisions: number[] = []
  const follow = followAgyLoginChanges((rev) => revisions.push(rev))
  try {
    await follow.ready
    await writeFile(
      tokenPath,
      tokenPayload({ accessToken: 'tok-2', refreshToken: 'ref-b', subject: 'acct-b' })
    )
    await vi.waitFor(() => expect(revisions.length).toBeGreaterThanOrEqual(1), { timeout: 3_000 })
    expect(agyDirectLoginRevision()).toBe(0)
  } finally {
    follow.release()
  }
})
