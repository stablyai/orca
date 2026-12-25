import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { countIo, expectIoAtScale } from '../../../shared/testing/operation-count.test-support'
import {
  _resetSecretStoreForTests,
  setSecretStore
} from '../../../shared/secure-storage/secret-store'
import { ensureActiveOrcaProfile } from '../profile-index-store'
import { getOrcaCloudAuthConfig } from '../cloud-auth/profile-cloud-auth-config'
import { linkOrcaProfileToCloud } from '../cloud-auth/profile-cloud-index'
import { clearOrcaCloudSession, saveOrcaCloudSession } from './profile-cloud-session-store'
import {
  forceRefreshOrcaCloudSession,
  readFreshOrcaCloudSession,
  refreshAfterRejectedAccessToken
} from './profile-cloud-session-refresh'

// #78912: joining a pending refresh retried a failed save twice per caller, and once when forced.
it.each([
  ['fresh', 2],
  ['rejected', 2],
  ['forced', 1]
] as const)(
  'bounds failed-save retries around a refresh a %s caller starts',
  async (leader, tries) => {
    const path = mkdtempSync(join(tmpdir(), 'orca-refresh-join-'))
    const id = ensureActiveOrcaProfile(path).profile.id
    onTestFinished(() => {
      clearOrcaCloudSession(id, path)
      _resetSecretStoreForTests()
      vi.unstubAllGlobals()
      vi.unstubAllEnvs()
      rmSync(path, { recursive: true, force: true })
    })
    const auth = getOrcaCloudAuthConfig(
      { ORCA_CLOUD_API_URL: 'https://auth.example.test', ORCA_CLOUD_CLIENT_ID: 'test' },
      false,
      false
    )
    if (!auth.configured) {
      throw new Error(auth.setupMessage)
    }
    const cloud = { userId: 'a', cloudProfileId: 'cp-a', email: 'a@example.test', linkedAt: 1 }
    linkOrcaProfileToCloud(id, cloud, path)
    const active = ensureActiveOrcaProfile(path)
    const session = {
      accessToken: 'access',
      refreshToken: 'current',
      expiresAt: 1,
      capabilities: { flags: {}, refreshedAt: 1 }
    }
    let seals = 0
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: () => {
        seals++
        throw new Error('sealing failed')
      },
      decryptString: () => {
        throw new Error('no sealed session')
      },
      describeProtectionGap: () => null,
      describeSealing: () => ({ kind: 'os-keychain' })
    })
    saveOrcaCloudSession(id, path, session, { spentOnFailure: true })
    const response = Promise.withResolvers<Response>()
    vi.stubEnv('no_proxy', 'auth.example.test')
    const request = vi.fn(() => response.promise)
    vi.stubGlobal('fetch', request)
    seals = 0
    const callers = {
      fresh: () => readFreshOrcaCloudSession(auth.config, active, path),
      rejected: () =>
        refreshAfterRejectedAccessToken(auth.config, active, path, session).then((result) => {
          if (result.status === 'skipped') {
            throw new Error('did not refresh')
          }
          return result
        }),
      forced: () => forceRefreshOrcaCloudSession(auth.config, active, path, session)
    }
    const first = callers[leader]()
    expect(seals).toBe(tries)
    const pending = [first]
    const io = countIo()
    try {
      await expectIoAtScale(
        () => null,
        (_, size) => {
          const retriesFor = (join: () => typeof first): number => {
            const before = seals
            for (let i = 0; i < size; i++) {
              pending.push(join())
            }
            return seals - before
          }
          expect(retriesFor(callers.fresh)).toBe(size)
          expect(retriesFor(callers.rejected)).toBe(size)
          expect(retriesFor(callers.forced)).toBe(0)
        },
        { n: 1, ceiling: { fs: 0, rpc: 0, sql: 0 }, io }
      )
    } finally {
      io.restore()
      response.resolve(
        Response.json({
          ...session,
          cloud,
          organizations: [],
          refreshToken: 'next',
          expiresAt: 4_000_000_000_000
        })
      )
      const results = await Promise.all(pending)
      expect(
        results.every(
          (result) => result.status === 'found' && result.session.refreshToken === 'next'
        )
      ).toBe(true)
      expect(request).toHaveBeenCalledTimes(1)
    }
  }
)
