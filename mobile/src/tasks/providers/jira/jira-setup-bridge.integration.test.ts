import { expect, it, vi } from 'vitest'
import { pair } from '@orca/test-host/main/runtime/mobile-desktop-relay/mobile-desktop-relay-phone.test-fixture'
import {
  fakeInput,
  topology
} from '@orca/test-host/main/runtime/rpc/server/runtime-rpc-jira-setup.test-fixture'
import { publishHostDescriptor } from '@orca/test-host/main/runtime/hosts/platform-probe/host-descriptor'
import {
  JIRA_CONNECT,
  JIRA_MOBILE_SETUP
} from '@orca/test-host/shared/work-items/jira-mobile-setup'
import {
  createBridgePortPair,
  disposeBridgePortPair
} from '@orca/test-mobile/mobile-web-shell/bridge/test-support/bridge-port-pair-test-harness'
import {
  decodeHostStatusReply,
  sendHostStatusRead
} from '@orca/test-mobile/query/host-status-query'
import { createStableLogicalRpcClient } from '@orca/test-mobile/transport/connection/stable-logical-rpc-client'
import { connect } from '@orca/test-mobile/transport/rpc/direct-rpc-connect'
import type { RpcClient } from '@orca/test-mobile/transport/rpc/rpc-client-contract'
import { JiraSetupRoute } from '@orca/test-mobile/tasks/providers/jira/jira-setup-transport'

async function joinedPhone(server: Awaited<ReturnType<typeof topology>>['desktop']['server']) {
  const offer = pair(server, 'mobile', 'Joined Jira fixture')
  const app = createStableLogicalRpcClient(
    connect(offer.endpoint, offer.deviceToken, offer.publicKeyB64),
    'lan'
  )
  try {
    await vi.waitFor(() => expect(app.getState()).toBe('connected'), { timeout: 10_000 })
    const facts = decodeHostStatusReply(await sendHostStatusRead(app))?.status
    if (!facts?.runtimeId || !facts.hostDescriptor?.installationId) {
      throw new Error('Fixture first hop did not publish a verified installation')
    }
    const { runtimeId } = facts
    const forwarded: {
      method: string
      executionHost: unknown
      expectedRuntimeSource: unknown
    }[] = []
    const rpc: RpcClient = {
      ...app,
      sendRequest(method, params, options) {
        forwarded.push({
          method,
          executionHost: options?.envelope?.executionHost,
          expectedRuntimeSource: options?.envelope?.expectedRuntimeSource
        })
        return app.sendRequest(method, params, options)
      }
    }
    return {
      forwarded,
      close: () => app.close(),
      bridge: (supportsSetup: boolean) =>
        createBridgePortPair({
          rpc,
          sessionEstablished: true,
          readHostStatus: () => facts,
          ...(supportsSetup ? { readJiraRouteAuthority: () => runtimeId } : {})
        })
    }
  } catch (error) {
    app.close()
    throw error
  }
}

it('joins page setup to the native bridge and verified local and relayed first-hop routes', async () => {
  const { desktop, host, saves } = await topology()
  const statusReads: string[] = []
  desktop.runtime.jiraStatus = async () => {
    statusReads.push(desktop.identity.sourceId)
    return { connected: false, viewer: null }
  }
  host.runtime.jiraStatus = async () => {
    statusReads.push(host.identity.sourceId)
    return { connected: true, viewer: null, activeSiteId: 'fixture-relay-site' }
  }
  const app = await joinedPhone(desktop.server)
  const bridge = app.bridge(true)
  try {
    await bridge.flush()
    const route = new JiraSetupRoute(
      bridge.client,
      () => true,
      () => {}
    )
    try {
      const local = await route.open()
      expect(local).toMatchObject({ executionHost: 'local', source: desktop.identity })
      await expect(
        route.connect(
          local,
          () => fakeInput,
          () => {}
        )
      ).resolves.toEqual({
        kind: 'connected'
      })
      expect(saves).toEqual([desktop.identity.sourceId])

      await desktop.select('fake-server')
      const remote = await route.open()
      expect(remote).toMatchObject({ executionHost: 'runtime:fake-server', source: host.identity })
      await expect(
        route.connect(
          remote,
          () => fakeInput,
          () => {}
        )
      ).resolves.toEqual({
        kind: 'connected'
      })
      expect(saves).toEqual([desktop.identity.sourceId, host.identity.sourceId])

      await desktop.select(null)
      await expect(route.status(remote)).resolves.toMatchObject({
        connected: true,
        activeSiteId: 'fixture-relay-site'
      })
      expect(app.forwarded.at(-1)).toEqual({
        method: 'jira.status',
        executionHost: 'runtime:fake-server',
        expectedRuntimeSource: host.identity
      })
      expect(statusReads).toEqual([host.identity.sourceId])
      publishHostDescriptor(host.identity.runtimeId, { installationId: 'fixture-replacement' })
      await expect(route.status(remote)).rejects.toMatchObject({ reason: 'jira_setup_unavailable' })
      expect(statusReads).toEqual([host.identity.sourceId])
    } finally {
      route.close()
    }
  } finally {
    await disposeBridgePortPair(bridge)
    app.close()
  }
})

it('refuses unsupported page and native Jira combinations before forwarding', async () => {
  const { desktop, saves } = await topology()
  const app = await joinedPhone(desktop.server)
  const current = app.bridge(true)
  const oldNative = app.bridge(false)
  try {
    await current.flush()
    await oldNative.flush()
    await expect(
      current.client.sendRequest(JIRA_MOBILE_SETUP, { phase: 'open' })
    ).resolves.toMatchObject({
      ok: false,
      error: { data: { jiraSetup: 'not-dispatched' } }
    })
    await expect(current.client.sendRequest(JIRA_CONNECT, fakeInput)).resolves.toMatchObject({
      ok: false,
      error: { data: { jiraSetup: 'not-dispatched' } }
    })
    expect(
      () =>
        new JiraSetupRoute(
          oldNative.client,
          () => true,
          () => {}
        )
    ).toThrow(expect.objectContaining({ reason: 'jira_setup_shell_unavailable' }))
    expect(app.forwarded).toEqual([])
    expect(saves).toEqual([])
  } finally {
    await disposeBridgePortPair(oldNative)
    await disposeBridgePortPair(current)
    app.close()
  }
})
