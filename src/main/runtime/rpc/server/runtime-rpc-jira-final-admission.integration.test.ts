// @orca-isolated-worker: the socket fixture installs its own process-wide app environment.
import { expect, it, vi } from 'vitest'
import { JIRA_CONNECT } from '../../../../shared/work-items/jira-mobile-setup'
import { publishHostDescriptor } from '../../hosts/platform-probe/host-descriptor'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcResponse } from '../core'
import { commit, fakeInput, setup, topology } from './runtime-rpc-jira-setup.test-fixture'

function holdJiraDispatch(runtime: OrcaRuntimeService) {
  const entered = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const route = runtime.routeDesktopBrowserBridgeRpc.bind(runtime)
  vi.spyOn(runtime, 'routeDesktopBrowserBridgeRpc').mockImplementation(async (...args) => {
    const result = await route(...args)
    if (args[0] === JIRA_CONNECT) {
      entered.resolve()
      await resume.promise
    }
    return result
  })

  return {
    // Unary routing runs after dispatcher admission and before the final handler-entry check.
    enterBefore: (reply: Promise<unknown>) =>
      Promise.race([
        entered.promise,
        reply.then(() => {
          throw new Error('Jira request answered before entering unary dispatch')
        })
      ]),
    release: () => resume.resolve()
  }
}

it('refuses a first-hop Jira write when its selector changes during dispatch', async () => {
  const { desktop, saves, phone } = await topology()
  const client = await phone()
  const binding = await setup(client, 'selected-desktop')
  const held = holdJiraDispatch(desktop.runtime)
  const pending = commit(client, 'selector-drift', binding)
  try {
    await held.enterBefore(pending)
    await desktop.select('fake-server')
  } finally {
    held.release()
  }

  const reply = await pending
  expect(saves).toEqual([])
  expect(reply).toMatchObject({
    ok: false,
    error: { code: 'jira_setup_destination_changed', data: { jiraSetup: 'not-dispatched' } }
  })
})

it('refuses delegated Jira when the executor installation changes during dispatch', async () => {
  const { desktop, host, saves, phone } = await topology()
  await desktop.select('fake-server')
  const client = await phone()
  const binding = await setup(client, 'selected-executor')
  const [link] = [...desktop.server['mobileDesktopRelay']!['links'].values()]
  if (!link?.socket) {
    throw new Error('Fixture needs an authenticated delegated socket')
  }
  const held = holdJiraDispatch(host.runtime)

  const id = 'executor-drift'
  link.replies.noteForwarded(id)
  expect(
    link.socket.send(
      JSON.stringify({
        id,
        method: JIRA_CONNECT,
        params: fakeInput,
        expectedRuntimeSource: binding.source
      })
    )
  ).toBe(true)
  const pending = client.next(id)
  try {
    await held.enterBefore(pending)
    publishHostDescriptor(host.identity.runtimeId, { installationId: 'replacement-installation' })
  } finally {
    held.release()
  }

  const reply = await pending
  expect(saves).toEqual([])
  expect(reply).toMatchObject({ ok: false, error: { code: 'jira_setup_failed' } })
})

it('refuses an authenticated Jira caller whose pairing is revoked during dispatch', async () => {
  const { desktop, saves, phone } = await topology()
  const client = await phone()
  const binding = await setup(client, 'revocable-phone')
  const id = 'revoked-during-dispatch'
  const answered = Promise.withResolvers<RpcResponse>()
  const dispatcher = desktop.server['dispatcher']
  const dispatch = dispatcher.dispatchStreamingObjects.bind(dispatcher)
  // The socket drops the reply after revocation, so observe the dispatcher response.
  vi.spyOn(dispatcher, 'dispatchStreamingObjects').mockImplementation((request, reply, options) =>
    dispatch(
      request,
      (response) => {
        reply(response)
        if (request.id === id) {
          answered.resolve(response)
        }
      },
      options
    )
  )
  const held = holdJiraDispatch(desktop.runtime)
  client.send(id, JIRA_CONNECT, fakeInput, binding.executionHost, binding.source, undefined, {
    jiraSetupLease: binding.lease
  })
  try {
    await held.enterBefore(answered.promise)
    expect(desktop.server['deviceRegistry']?.removeDevice(client.deviceId)).toBe(true)
  } finally {
    held.release()
  }

  const reply = await answered.promise
  expect(saves).toEqual([])
  expect(reply).toMatchObject({ id, ok: false })
})
