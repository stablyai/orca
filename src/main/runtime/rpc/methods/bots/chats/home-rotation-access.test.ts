import { randomUUID } from 'node:crypto'
import { afterEach, expect, it } from 'vitest'
import { HOME_ROTATION_OFF } from '#shared/bots/bot-home-rotation'
import {
  rig,
  settleTeammateRig,
  TEAMMATE
} from '../../../../../bots/team-share/teammate-tabs.test-support'
import { withTeamSharingOn } from '../../../../../bots/team-share/team-sharing-switch.test-fixture'
import { RpcDispatcher } from '../../../dispatcher'
import { loadAllRpcMethods } from '../../rpc-method-registry'

const ALL_RPC_METHODS = await loadAllRpcMethods()

withTeamSharingOn()
afterEach(settleTeammateRig)

it('lets an owner phone save rotation while neither shared mutation path can alter or clear it', async () => {
  const r = await rig()
  const phone = new RpcDispatcher({
    runtime: r.runtime,
    methods: ALL_RPC_METHODS,
    callerScope: { kind: 'mobile' }
  })
  const request = (method: string, params: unknown) => ({
    id: randomUUID(),
    authToken: '',
    method,
    params
  })
  const setting = { ...HOME_ROTATION_OFF, on: true, afterTurns: 100 }
  const saved = await phone.dispatch(
    request('bots.homeRotation.set', { botId: TEAMMATE.botId, patch: setting }),
    { clientKind: 'mobile', pairedDeviceId: 'owner-phone' }
  )
  expect(saved).toMatchObject({ ok: true })
  const stored = () =>
    r.runtime.parts.bots.records.list().find((bot) => bot.id === TEAMMATE.botId)?.homeRotation
  expect(stored()?.setting).toEqual(setting)
  const before = JSON.stringify(stored())
  for (const homeRotation of [{ ...setting, on: false }, null]) {
    expect(
      await r.send('mate-desk', 'bots.update', { botId: TEAMMATE.botId, updates: { homeRotation } })
    ).toMatchObject({ ok: false })
    expect(JSON.stringify(stored())).toBe(before)
  }
  expect(
    await r.send('mate-desk', 'bots.homeRotation.set', {
      botId: TEAMMATE.botId,
      patch: { on: false }
    })
  ).toMatchObject({ ok: false })
  expect(JSON.stringify(stored())).toBe(before)

  const owner = new RpcDispatcher({ runtime: r.runtime, methods: ALL_RPC_METHODS })
  expect(
    await owner.dispatch(
      request('bots.update', {
        botId: TEAMMATE.botId,
        updates: { homeRotation: { ...setting, afterTurns: 200 } }
      }),
      { caller: { kind: 'desktop' } }
    )
  ).toMatchObject({ ok: true })
  expect(stored()?.setting.afterTurns).toBe(200)
  expect(
    await owner.dispatch(
      request('bots.update', { botId: TEAMMATE.botId, updates: { homeRotation: null } }),
      { caller: { kind: 'local-cli' } }
    )
  ).toMatchObject({ ok: false })
  expect(stored()?.setting).toEqual({ ...setting, afterTurns: 200 })
})
