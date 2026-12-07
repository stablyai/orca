// @orca-isolated-worker: the socket fixture installs its own process-wide app environment.
import { expect, it, vi } from 'vitest'
import { REMOTE_RUNTIME_MAX_INBOUND_FRAME_BYTES } from '../../../../shared/remote-runtime/remote-runtime-memory-limits'
import {
  JIRA_CONNECT,
  JIRA_MOBILE_DESTINATION_CAPABILITY,
  JIRA_MOBILE_SETUP,
  JIRA_RELAY_REQUEST_PREFIX
} from '../../../../shared/work-items/jira-mobile-setup'
import { publishHostDescriptor } from '../../hosts/platform-probe/host-descriptor'
import {
  commit,
  removeFakeServer,
  fakeInput,
  setup,
  capturedRelaySockets,
  fakeHost,
  topology
} from './runtime-rpc-jira-setup.test-fixture'

it('saves only at the selected and verified local, relayed, and separately paired installations', async () => {
  const { desktop, host, saves, phone } = await topology()
  const relayedPhone = await phone()
  const local = await setup(relayedPhone, 'desktop')
  expect(local).toMatchObject({ executionHost: 'local', source: desktop.identity })
  // An unset name setting still labels the destination with the name status publishes.
  expect(desktop.runtime.getClientSettings().machineName).toBe('')
  expect(local.label).toBe(desktop.runtime.getStatus().machineName)
  expect(local.label).not.toBe('This computer')
  expect(await commit(relayedPhone, 'local', local)).toMatchObject({
    ok: true,
    result: { ok: true }
  })
  await desktop.select('fake-server')
  const relay = await setup(relayedPhone, 'relay')
  expect(relay).toMatchObject({ executionHost: 'runtime:fake-server', source: host.identity })
  expect(await commit(relayedPhone, 'relayed', relay)).toMatchObject({
    ok: true,
    result: { ok: true }
  })
  const third = await fakeHost('fake-separately-paired-installation', saves)
  const direct = await phone(third)
  const separate = await setup(direct, 'separate')
  expect(separate).toMatchObject({ executionHost: 'local', source: third.identity })
  expect(await commit(direct, 'direct', separate)).toMatchObject({ ok: true, result: { ok: true } })
  expect(saves).toEqual([
    desktop.identity.sourceId,
    host.identity.sourceId,
    third.identity.sourceId
  ])
})

it('keeps persistence untouched for legacy, selector epoch, and stale installation refusals', async () => {
  const { desktop, saves, phone } = await topology()
  const client = await phone()
  client.send('legacy', JIRA_CONNECT, fakeInput, null)
  expect(await client.next('legacy')).toMatchObject({
    ok: false,
    error: { code: 'jira_setup_update_needed', data: { jiraSetup: 'not-dispatched' } }
  })
  const reservedId = `${JIRA_RELAY_REQUEST_PREFIX}fixture-direct`
  client.send(reservedId, JIRA_CONNECT, fakeInput, null, desktop.identity)
  expect(await client.next(reservedId)).toMatchObject({
    ok: false,
    error: { data: { jiraSetup: 'not-dispatched' } }
  })
  const old = await setup(client, 'before-selection')
  await desktop.select('fake-server')
  removeFakeServer()
  await desktop.repair()
  expect(await commit(client, 'changed-then-repaired', old)).toMatchObject({
    ok: false,
    error: { data: { jiraSetup: 'not-dispatched' } }
  })
  const previousInstallation = await setup(client, 'before-replacement')
  publishHostDescriptor(desktop.identity.runtimeId, {
    installationId: 'fake-replaced-installation'
  })
  expect(await commit(client, 'stale-source', previousInstallation)).toMatchObject({
    ok: false,
    error: { data: { jiraSetup: 'not-dispatched' } }
  })
  expect(saves).toEqual([])
})

it('allows an admitted local write to finish only on its original installation', async () => {
  const { desktop, saves, phone } = await topology()
  const client = await phone()
  const binding = await setup(client, 'admitted-local')
  const entered = Promise.withResolvers<void>()
  const hold = Promise.withResolvers<void>()
  const save = desktop.runtime.jiraConnect.bind(desktop.runtime)
  desktop.runtime.jiraConnect = async (args) => {
    entered.resolve()
    await hold.promise
    return save(args)
  }
  const pending = commit(client, 'admitted', binding)
  try {
    await entered.promise
    await desktop.select('fake-server')
  } finally {
    hold.resolve()
  }
  expect(await pending).toMatchObject({ ok: true, result: { ok: true } })
  expect(saves).toEqual([desktop.identity.sourceId])
})

it('admits v2 sends in order, enforces the encoded bound, and retires the ambiguous link', async () => {
  const { desktop, saves, phone } = await topology()
  await desktop.select('fake-server')
  const client = await phone()
  const other = await phone()
  const beforeQueue = await setup(client, 'before-queue')
  await setup(other, 'other')
  const relay = desktop.server['mobileDesktopRelay']!
  const [link, independent] = [...relay['links'].values()]
  const [captured] = capturedRelaySockets()
  if (!link?.socket || !independent || !captured) {
    throw new Error('Fixture needs two live passthrough sockets')
  }
  expect(captured.handshake.framing).toBe('v2')
  const socket = link.socket
  let buffered = 2 * 1024 * 1024
  vi.spyOn(captured.ws, 'bufferedAmount', 'get').mockImplementation(() => buffered)
  link.replies.noteForwarded('ordinary-queue')
  expect(
    socket.send(
      JSON.stringify({ id: 'ordinary-queue', method: 'status.get', params: { probe: true } })
    )
  ).toBe(true)
  expect(await commit(client, 'backlogged', beforeQueue)).toMatchObject({
    ok: false,
    error: { data: { jiraSetup: 'not-dispatched' } }
  })
  expect(saves).toEqual([])
  buffered = 0
  expect(await client.next('ordinary-queue')).toMatchObject({ ok: true })

  // Two-byte UTF-8 code points make a character-counting frame limit fail this control.
  const prefix = '{"id":"exact-cap","method":"status.get","params":{"probe":true},"padding":"'
  const suffix = '"}'
  const utf8Budget =
    (REMOTE_RUNTIME_MAX_INBOUND_FRAME_BYTES / 4) * 3 - 82 - prefix.length - suffix.length
  const padded = 'é'.repeat(Math.floor(utf8Budget / 2)) + (utf8Budget % 2 ? 'x' : '')
  const admit = vi.fn(() => true)
  expect(socket.sendImmediate?.(`${prefix}${padded}x${suffix}`, admit)).toBe('refused')
  expect(admit).not.toHaveBeenCalled()
  link.replies.noteForwarded('exact-cap')
  expect(socket.sendImmediate?.(prefix + padded + suffix, admit)).toBe('sent')
  expect(await client.next('exact-cap')).toMatchObject({ ok: true })

  const control = await setup(client, 'healthy-after-encoded-limit')
  expect(await commit(client, 'healthy-commit', control)).toMatchObject({
    ok: true,
    result: { ok: true }
  })
  expect(saves).toEqual(['fake-server-installation'])

  const beforeClose = await setup(client, 'before-close')
  vi.spyOn(captured.ws, 'send').mockImplementationOnce(() => {
    captured.ws.emit('error', new Error('fake synchronous transport loss'))
    throw new Error('fake transport refused to finish writing')
  })
  expect(await commit(client, 'ambiguous', beforeClose)).toMatchObject({
    ok: false,
    error: { data: { jiraSetup: 'delivery-unknown' } }
  })
  expect([...relay['links'].values()].map((held) => held.phone.connectionId)).toEqual([
    independent.phone.connectionId
  ])
  expect(saves).toEqual(['fake-server-installation'])
  const replacement = await setup(client, 'replacement')
  expect(await commit(client, 'new-link-commit', replacement)).toMatchObject({ ok: true })
  expect(saves).toEqual(['fake-server-installation', 'fake-server-installation'])
})

it('refuses a credential when another relay link fills the shared outbound budget', async () => {
  const { desktop, saves, phone } = await topology()
  await desktop.select('fake-server')
  const client = await phone()
  const neighbor = await phone()
  const beforeBudget = await setup(client, 'before-budget')
  await setup(neighbor, 'independent')
  const [, neighborSocket] = capturedRelaySockets()
  if (!neighborSocket) {
    throw new Error('Fixture needs a second passthrough socket')
  }
  const blocked = vi
    .spyOn(neighborSocket.ws, 'bufferedAmount', 'get')
    .mockReturnValue(32 * 1024 * 1024)
  expect(await commit(client, 'budget-refusal', beforeBudget)).toMatchObject({
    ok: false,
    error: { data: { jiraSetup: 'not-dispatched' } }
  })
  expect(saves).toEqual([])
  blocked.mockRestore()
  const healthy = await setup(client, 'healthy-after-budget')
  expect(await commit(client, 'healthy-after-cap', healthy)).toMatchObject({ ok: true })
  expect(saves).toEqual(['fake-server-installation'])
})

it('refuses old executors and delegated writes lacking verified source without touching persistence', async () => {
  const { desktop, host, saves, phone } = await topology()
  await desktop.select('fake-server')
  const client = await phone()
  const status = host.runtime.getStatus()
  const capabilities = vi.spyOn(host.runtime, 'getStatus').mockReturnValue({
    ...status,
    capabilities: status.capabilities?.filter(
      (capability) => capability !== JIRA_MOBILE_DESTINATION_CAPABILITY
    )
  })
  client.send('old-executor', JIRA_MOBILE_SETUP, { phase: 'open' }, null)
  expect(await client.next('old-executor')).toMatchObject({
    ok: false,
    error: { code: 'jira_setup_update_needed', data: { jiraSetup: 'not-dispatched' } }
  })
  capabilities.mockRestore()
  await setup(client, 'current-executor')
  const [link] = [...desktop.server['mobileDesktopRelay']!['links'].values()]
  if (!link?.socket) {
    throw new Error('Fixture needs a delegated socket')
  }
  link.replies.noteForwarded('missing-source')
  expect(
    link.socket.send(
      JSON.stringify({ id: 'missing-source', method: JIRA_CONNECT, params: fakeInput })
    )
  ).toBe(true)
  expect(await client.next('missing-source')).toMatchObject({
    ok: false,
    error: { code: 'jira_setup_failed' }
  })
  expect(saves).toEqual([])
})
