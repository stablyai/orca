import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { removeTreeSync } from '../../../../../shared/file-write/windows-transient-lock-removal'
import { toAuthenticatedDevice } from '../../server/pairing/device-principal'
import { DeviceRegistry } from '../../server/pairing/device-registry'
import { authenticateMobileE2EE } from './mobile-e2ee-auth-validation'
import type { DesktopMobileE2EEV2Session } from './mobile-e2ee-v2-desktop-session'

afterEach(() => vi.unstubAllEnvs())

it('over Relay, takes capabilities on token auth from a paired computer only, never a phone', () => {
  vi.stubEnv('ORCA_TEST_RUNTIME_RELAY_PAIRING', '1')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: token auth reads only the transcript hash
  const v2Session = { transcriptHashB64: 'transcript' } as DesktopMobileE2EEV2Session
  const plaintext = JSON.stringify({
    type: 'e2ee_auth',
    v: 2,
    transcriptHashB64: 'transcript',
    deviceToken: 'token',
    clientCapabilities: ['rpc.binary-channels.v1']
  })
  const auth = (scope: string) =>
    authenticateMobileE2EE({
      plaintext,
      v2Session,
      transport: 'relay',
      resolveDevice: () => ({ deviceToken: 'token', scope })
    })
  expect(auth('runtime')).toMatchObject({
    ok: true,
    clientCapabilities: ['rpc.binary-channels.v1']
  })
  expect(auth('mobile')).toEqual({ ok: false, code: 'bad_auth' })
})

it('never signs a legacy auth naming a teammate view in as the plain device', () => {
  const auth = (extra: Record<string, unknown>) =>
    authenticateMobileE2EE({
      plaintext: JSON.stringify({ type: 'e2ee_auth', deviceToken: 'token', ...extra }),
      v2Session: null,
      resolveDevice: () => ({ deviceToken: 'token', scope: 'runtime' })
    })
  expect(auth({})).toMatchObject({ ok: true })
  expect(auth({ teammateView: { accountId: 'acct-maya', botId: 'ivy' } })).toEqual({
    ok: false,
    code: 'bad_auth'
  })
})

it('never lets a pairing limited to projects name a teammate view, as a full pairing may', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-scoped-view-'))
  try {
    const registry = new DeviceRegistry(dir)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: token auth reads only the transcript hash
    const v2Session = { transcriptHashB64: 'transcript' } as DesktopMobileE2EEV2Session
    const auth = (projectAccess?: { kind: 'projects'; repoIds: string[] }) => {
      const link = registry.addDevice('Link', 'runtime', 'network', [], { projectAccess })
      return authenticateMobileE2EE({
        plaintext: JSON.stringify({
          type: 'e2ee_auth',
          v: 2,
          transcriptHashB64: 'transcript',
          deviceToken: link.token,
          teammateView: { accountId: 'acct-maya', botId: 'ivy' }
        }),
        v2Session,
        // The device as a socket resolves it: the registry row with its effective access.
        resolveDevice: (token) => {
          const row = registry.validateToken(token)
          return row ? toAuthenticatedDevice(row, registry, token) : null
        }
      })
    }
    expect(auth()).toMatchObject({ ok: true })
    expect(auth({ kind: 'projects', repoIds: ['a'] })).toEqual({ ok: false, code: 'bad_auth' })
  } finally {
    removeTreeSync(dir)
  }
})
