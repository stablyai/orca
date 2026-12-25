import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, beforeEach, expect, it } from 'vitest'
import { dshGatewayConfigKey, type DshLocalGateway } from '#shared/settings/dsh-local-gateway'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { loadDshGateway } from '../../persistence/applying-settings/dsh-gateway-consent'
import { handleSettingsSet } from './settings-set-handler'

const gateway: DshLocalGateway = {
  enabled: true,
  baseUrl: 'https://127.0.0.1:8146/v1',
  model: 'local',
  api: 'openai-responses'
}

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'dsh-consent-'))
})

afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

it('only saves the chat destination approved by the host and rejects replayed settings', async () => {
  const store = createStore()
  const save = (
    route: DshLocalGateway,
    confirmDshGateway?: (target: DshLocalGateway) => Promise<boolean>
  ) =>
    handleSettingsSet(
      store,
      undefined,
      { sender: { id: 1 } },
      { dshLocalGateway: route },
      undefined,
      {
        confirmDshGateway
      }
    )
  const forged = { ...gateway, approvedChatTarget: dshGatewayConfigKey(gateway) }
  await expect(save(forged)).rejects.toThrow(/gateway/i)
  expect(() => store.updateSettings({ dshLocalGateway: forged })).toThrow(/gateway/i)
  expect(store.getSettings().dshLocalGateway).toBeUndefined()
  await save({ ...gateway, baseUrl: `${gateway.baseUrl}/` }, async (target) => {
    expect(target).toEqual(gateway)
    return true
  })
  const saved = store.getSettings().dshLocalGateway
  assert.isDefined(saved)
  const other = { ...gateway, baseUrl: 'http://localhost:8123/v1' }
  await expect(save(other, async () => false)).rejects.toThrow(/gateway/i)
  expect(store.getSettings().dshLocalGateway).toEqual(saved)
  expect(loadDshGateway(gateway)).toEqual({ ...gateway, enabled: false })
  expect(loadDshGateway({ ...saved, model: 'other' })?.enabled).toBe(false)
  await closeTestStores()
  const reopened = createStore()
  expect(reopened.getSettings().dshLocalGateway).toMatchObject(gateway)
  reopened.updateSettings({ dshLocalGateway: { ...saved, enabled: false } })
  expect(() => reopened.updateSettings({ dshLocalGateway: saved })).toThrow(/gateway/i)
  expect(reopened.getSettings().dshLocalGateway?.enabled).toBe(false)
})

it('does not revive a gateway disabled while an edit was awaiting confirmation', async () => {
  const store = createStore()
  const disabled = { ...gateway, enabled: false }
  const confirmDshGateway = async () => {
    store.updateSettings({ dshLocalGateway: disabled })
    return true
  }
  const pending = handleSettingsSet(
    store,
    undefined,
    { sender: { id: 1 } },
    { dshLocalGateway: gateway },
    undefined,
    { confirmDshGateway }
  )
  await expect(pending).rejects.toThrow(/gateway/i)
  expect(store.getSettings().dshLocalGateway).toEqual(disabled)
})
