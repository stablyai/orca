import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/bot.test-fixture'
import { FakeDingTalkServer } from './__tests__/fake-dingtalk-server'
import { DingTalkCredentialStore } from './dingtalk-credential-store'
import { DingTalkHostService } from './dingtalk-host-service'
import {
  cancelDingTalkQrSession,
  pollDingTalkQrSession,
  startDingTalkQrSession
} from './dingtalk-setup-service'

const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

describe('DingTalk QR setup', () => {
  const cleanups: (() => Promise<void> | void)[] = []
  let previous: PropertyDescriptor | undefined
  beforeEach(() => {
    previous = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => null,
      encryptString: () => {
        throw new Error('unused')
      },
      decryptString: () => {
        throw new Error('unused')
      }
    })
  })
  afterEach(async () => {
    for (const fn of cleanups.splice(0).toReversed()) {
      await fn()
    }
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previous ?? { value: undefined, writable: true, configurable: true }
    )
  })

  it('saves nothing when the QR session is cancelled while its successful poll is in flight', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dingtalk-qr-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const server = new FakeDingTalkServer()
    server.registerApp('dingqrcreated0001', 'qr_secret')
    await server.start()
    cleanups.push(() => server.close())
    const credentialStore = new DingTalkCredentialStore(join(dir, 'apps.enc'))
    const host = new DingTalkHostService({
      userDataPath: dir,
      getBots: () => [makeTestBot({ id: 'bot-scout', name: 'Scout' })],
      seam: () => null,
      host: () => ({}),
      credentialStore,
      isEnabled: () => true,
      apiBaseUrl: server.baseUrl
    })
    cleanups.push(() => host.stop())
    let sessionId = ''
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })
    const fetchImpl: typeof fetch = async (url) => {
      const path = new URL(String(url)).pathname
      if (path.endsWith('/init')) {
        return json({ errcode: 0, nonce: 'n1' })
      }
      if (path.endsWith('/begin')) {
        return json({
          errcode: 0,
          device_code: 'dc1',
          verification_uri_complete:
            'https://open-dev.dingtalk.com/openapp/registration/openClaw?user_code=X',
          expires_in: 7200,
          interval: 2
        })
      }
      // The person closes the dialog while DingTalk answers SUCCESS.
      cancelDingTalkQrSession(sessionId)
      return json({
        errcode: 0,
        status: 'SUCCESS',
        client_id: 'dingqrcreated0001',
        client_secret: 'qr_secret'
      })
    }
    const started = await startDingTalkQrSession('bot-scout', { fetchImpl })
    expect(started.ok).toBe(true)
    sessionId = started.ok ? started.value.sessionId : ''
    expect(
      started.ok && new URL(started.value.verificationUriComplete).searchParams.get('source')
    ).toBe('ORCA')
    const updates: unknown[] = []
    const polled = await pollDingTalkQrSession(
      host,
      async (_id, updater) =>
        updates.push(updater(makeTestBot({ id: 'bot-scout', name: 'Scout' }))),
      sessionId,
      undefined,
      { fetchImpl }
    )
    expect(polled).toEqual({ ok: true, value: { status: 'expired' } })
    expect(await credentialStore.listApps()).toEqual([])
    expect(updates).toEqual([])
  })
})
