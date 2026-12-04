import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { ConnectorCloud } from '../../../connector-cloud/connector-cloud'
import { fakeMachine } from '../../../connector-cloud/fake-connector-seam.test-fixture'
import { guardPairedSlackSetupDispatch } from '../../../ipc/runtime-environments/requests/paired-slack-setup-dispatch'
import { pairedRuntimeConnectionFromOffer } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { prepareCurrentRuntimeRequest } from '../../../../shared/remote-runtime/requests/remote-runtime-request-preparation'
import { BOT_SLACK_SET_UP_APP_FOR_ACCOUNT_METHOD } from '../../../../shared/rpc-contract/bots-connector-setup-params'
import type { RpcContext } from '../core'
import { BOT_SLACK_METHODS } from './bots-slack'

it('refuses desktop Slack setup when sign-out lands before the transport sends', async () => {
  let desktopAccount: string | null = 'owner'
  let dispatched = false
  const guard = guardPairedSlackSetupDispatch('owner', () => desktopAccount)
  const request = prepareCurrentRuntimeRequest({
    connection: pairedRuntimeConnectionFromOffer({
      endpoint: 'ws://127.0.0.1:1234',
      deviceToken: 'seeded-token',
      publicKeyB64: 'seeded-key'
    }),
    guard,
    current: () => true,
    deadline: performance.now() + 30_000,
    expire: () => {
      throw new Error('Unexpected request expiry')
    },
    consume: () => {
      dispatched = true
    }
  })
  desktopAccount = null
  await expect(request).rejects.toMatchObject({ code: 'account_changed' })
  expect(dispatched).toBe(false)
})

it('refuses the saved Slack grant when the paired account changes while the host says hello', async () => {
  let hostAccount = 'owner'
  const ready = Promise.withResolvers<void>()
  const context = {
    runtime: {
      bots: { assertEnabled: () => {} },
      getConnectorCloud: () => ({
        knownAccount: () => hostAccount,
        signedInAccount: () => hostAccount,
        withConnection: async (setUp: () => Promise<unknown>) => {
          await ready.promise
          return setUp()
        },
        call: () => {
          throw new Error('Setup must never call Slack as a different account')
        }
      })
    }
  }
  const method = BOT_SLACK_METHODS.find(
    ({ name }) => name === BOT_SLACK_SET_UP_APP_FOR_ACCOUNT_METHOD
  )!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the named method accepts these validated fields.
  const params = { botId: 'bot-1', teamId: 'T1', expectedAccountId: 'owner' } as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the setup method only uses the connector client and bot admission above.
  const result = method.handler(params, context as unknown as RpcContext)
  hostAccount = 'different-account'
  ready.resolve()
  await expect(result).resolves.toEqual({ ok: false, error: 'account_changed' })
})

it.each(['first mint', '401 response', 'renewal'] as const)(
  'does not send a saved-grant request after sign-out during %s',
  async (signOutDuring) => {
    const profile = mkdtempSync(join(tmpdir(), 'slack-account-boundary-'))
    try {
      const pending = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      let mints = 0
      let sends = 0
      const cloud = new ConnectorCloud({
        userDataPath: profile,
        machine: fakeMachine(() => null),
        origin: 'https://connector.example.test',
        account: () => 'owner',
        isFenced: () => false,
        mintFor: () => async () => {
          mints++
          if (signOutDuring === 'first mint' || (signOutDuring === 'renewal' && mints === 2)) {
            pending.resolve()
            await release.promise
          }
          return {
            ok: true,
            value: { connectorToken: `seeded-${mints}`, expiresAt: Date.now() + 120_000 }
          }
        },
        fetchImpl: async () => {
          sends++
          if (signOutDuring === '401 response') {
            pending.resolve()
            await release.promise
          }
          return Response.json({ error: 'unauthorized' }, { status: 401 })
        }
      })
      const result = setupOnHost(cloud)
      await pending.promise
      cloud.signOutStarted()
      release.resolve()

      const refusal = await result
      expect(sends).toBe(signOutDuring === 'first mint' ? 0 : 1)
      expect(mints).toBe(signOutDuring === 'renewal' ? 2 : 1)
      expect(refusal).toEqual({ ok: false, error: 'account_changed' })
    } finally {
      rmSync(profile, { recursive: true, force: true })
    }
  }
)

function setupOnHost(cloud: ConnectorCloud) {
  const method = BOT_SLACK_METHODS.find(
    ({ name }) => name === BOT_SLACK_SET_UP_APP_FOR_ACCOUNT_METHOD
  )!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the named method accepts these validated fields.
  const params = { botId: 'bot-1', teamId: 'T1', expectedAccountId: 'owner' } as never
  const context = { runtime: { bots: { assertEnabled: () => {} }, getConnectorCloud: () => cloud } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the refused setup uses only the connector and bot admission.
  return method.handler(params, context as unknown as RpcContext)
}
