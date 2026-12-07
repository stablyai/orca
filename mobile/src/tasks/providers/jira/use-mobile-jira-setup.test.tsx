import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  JIRA_CONNECT,
  JIRA_MOBILE_DESTINATION_CAPABILITY,
  JIRA_MOBILE_SETUP
} from '../../../../../src/shared/work-items/jira-mobile-setup'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import { recordRuntimeStatusProbe } from '../../../transport/connection/runtime-status-probe'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import { useMobileJiraSetup } from './use-mobile-jira-setup'

const { listClients } = vi.hoisted(() => ({
  listClients: vi.fn<() => { hostId: string; client: RpcClient }[]>()
}))
vi.mock('../../../transport/connection/client-context', () => ({
  useRpcClientContext: () => ({ getAllClients: listClients })
}))

const flowId = '03000000-0000-4000-8000-000000000001'
const lease = '04000000-0000-4000-8000-000000000001'
const newCapability = [JIRA_MOBILE_DESTINATION_CAPABILITY]

function fakeHost(name: string, executionHost = 'local', capabilities = newCapability) {
  let state: ConnectionState = 'connected'
  const notify = new Set<(state: ConnectionState) => void>()
  const shellListeners = new Set<() => void>()
  const runtimeId = `fake-runtime-${name}`
  const sourceId = `fake-installation-${name}`
  const status = { runtimeId, hostDescriptor: { installationId: sourceId }, capabilities }
  const source =
    executionHost === 'local'
      ? { runtimeId, sourceId }
      : {
          runtimeId: 'fake-runtime-executor',
          sourceId: 'fake-installation-executor'
        }
  const ok = (result: unknown): RpcResponse => ({
    id: 'fake',
    ok: true,
    result,
    _meta: { runtimeId }
  })
  const prepare = vi.fn<() => Promise<RpcResponse>>().mockImplementation(async () => ok({ lease }))
  let opening = ok({ executionHost, source, label: 'Same computer name', flowId })
  let statusInstallation = sourceId
  let commit: RpcResponse | Promise<RpcResponse> = ok({ ok: true })
  let refuseBeforeHandoff = false
  const commitCounts = { invoked: 0, handedOff: 0 }
  let jiraStatus: RpcResponse = {
    id: 'fake',
    ok: true,
    result: { connected: true },
    _meta: { runtimeId: source.runtimeId }
  }
  const sent: { method: string; envelope?: unknown }[] = []
  const client: RpcClient = {
    async sendRequest(method, params, options) {
      if (method === JIRA_CONNECT) {
        commitCounts.invoked += 1
        if (refuseBeforeHandoff) {
          throw new Error('fixture refused before send')
        }
      }
      options?.beforeSend?.()
      sent.push({ method, envelope: options?.envelope })
      if (method === JIRA_MOBILE_SETUP) {
        if (
          params &&
          typeof params === 'object' &&
          'phase' in params &&
          params.phase === 'prepare'
        ) {
          return prepare()
        }
        return opening
      }
      if (method === JIRA_CONNECT) {
        commitCounts.handedOff += 1
        return commit
      }
      return jiraStatus
    },
    getState: () => state,
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => 1,
    getGeneration: () => 1,
    onStateChange(listener) {
      notify.add(listener)
      return () => {
        notify.delete(listener)
      }
    },
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    notifyForeground: () => {},
    close: () => {}
  }
  recordRuntimeStatusProbe(client, status)
  return {
    client,
    sent,
    source,
    prepare,
    commitCounts,
    refuseCommitBeforeHandoff: () => {
      refuseBeforeHandoff = true
    },
    setOpen: (reply: RpcResponse) => {
      opening = reply
    },
    openWith: (fields: Record<string, unknown>) => {
      opening = ok({ executionHost, source, flowId, ...fields })
    },
    setJiraStatus: (result: Record<string, unknown>) => {
      jiraStatus = { id: 'fake', ok: true, result, _meta: { runtimeId: source.runtimeId } }
    },
    replaceInstallation: () => {
      statusInstallation = `${sourceId}-replacement`
      recordRuntimeStatusProbe(client, {
        ...status,
        hostDescriptor: { installationId: statusInstallation }
      })
    },
    setCommit: (reply: RpcResponse | Promise<RpcResponse>) => {
      commit = reply
    },
    failStatus: () => {
      jiraStatus = { id: 'fake', ok: false, error: { code: 'fake_failure', message: '' } }
    },
    setState(next: ConnectionState) {
      state = next
      for (const listener of notify) {
        listener(next)
      }
    },
    useBridge(stamp: string | null) {
      client.getShellHostStatus = () => status
      client.getJiraSetupStamp = () => stamp
      client.onJiraSetupStampChange = (listener) => {
        shellListeners.add(listener)
        return () => {
          shellListeners.delete(listener)
        }
      }
      return (next: string | null) => {
        stamp = next
        for (const listener of shellListeners) {
          listener()
        }
      }
    }
  }
}

let model: ReturnType<typeof useMobileJiraSetup>
let tree: ReactTestRenderer | undefined

function Probe({
  hostId,
  client,
  hostName
}: {
  hostId: string
  client: RpcClient
  hostName?: string
}) {
  model = useMobileJiraSetup(hostId, client, true, hostName)
  return null
}

async function show(hostId: string, client: RpcClient, hostName?: string) {
  listClients.mockReturnValue([{ hostId, client }])
  const probe = <Probe hostId={hostId} client={client} hostName={hostName} />
  await act(async () => {
    if (tree) {
      tree.update(probe)
    } else {
      tree = create(probe)
    }
  })
}

async function leaveUnresolved(host: ReturnType<typeof fakeHost>, hostId = 'paired-a') {
  host.setCommit({ id: 'fake', ok: true, result: { ok: false }, _meta: { runtimeId: 'x' } })
  await show(hostId, host.client)
  await open()
  await fillDraft()
  await act(async () => model.submit())
  expect(model.unresolved?.outcome).toBe('unknown')
}

const methods = (host: ReturnType<typeof fakeHost>) => host.sent.map(({ method }) => method)

async function open() {
  await act(async () => model.open())
}

async function fillDraft() {
  await act(async () => {
    model.edit('siteUrl', 'fixture.invalid')
    model.edit('email', 'fixture@example.invalid')
    model.edit('apiToken', 'fixture-input')
  })
}

afterEach(async () => {
  await act(async () => tree?.unmount())
  tree = undefined
})

describe('Jira setup transport ownership', () => {
  it('latches a disconnect edge while prepare is still pending', async () => {
    const host = fakeHost('a')
    const delayed = Promise.withResolvers<RpcResponse>()
    host.prepare.mockReturnValue(delayed.promise)
    await show('paired-a', host.client)
    await open()
    await fillDraft()
    await act(async () => {
      void model.submit()
    })
    await act(async () => {
      host.setState('disconnected')
      host.setState('connected')
      delayed.resolve({
        id: 'fake',
        ok: true,
        result: { lease },
        _meta: { runtimeId: host.source.runtimeId }
      })
    })
    expect(host.sent.map((call) => call.method)).toEqual([JIRA_MOBILE_SETUP, JIRA_MOBILE_SETUP])
    expect(Boolean(model.draft.apiToken)).toBe(false)
    expect(model.view).toMatchObject({ kind: 'refused', outcome: { kind: 'nothing-sent' } })
  })

  it('retires a paused setup on an A → B → A host switch with identical labels', async () => {
    const a = fakeHost('a')
    const b = fakeHost('b')
    const delayed = Promise.withResolvers<RpcResponse>()
    a.prepare.mockReturnValue(delayed.promise)
    await show('paired-a', a.client)
    await open()
    await fillDraft()
    await act(async () => {
      void model.submit()
    })
    await show('paired-b', b.client)
    await show('paired-a', a.client)
    await act(async () =>
      delayed.resolve({
        id: 'fake',
        ok: true,
        result: { lease },
        _meta: { runtimeId: a.source.runtimeId }
      })
    )
    expect(a.sent.map((call) => call.method)).toEqual([JIRA_MOBILE_SETUP, JIRA_MOBILE_SETUP])
    expect(b.sent).toHaveLength(0)
    expect(model.view.kind).toBe('closed')
  })

  it('requires current first-hop capabilities and a verified bridge stamp', async () => {
    const oldHost = fakeHost('a', 'local', ['jira.mobile-connect.v1'])
    await show('paired-a', oldHost.client)
    await open()
    expect(oldHost.sent).toHaveLength(0)
    expect(model.view).toMatchObject({
      kind: 'refused',
      outcome: { reason: 'jira_setup_update_needed' }
    })
    const oldShell = fakeHost('b')
    oldShell.useBridge(null)
    await show('paired-b', oldShell.client)
    await open()
    expect(oldShell.sent).toHaveLength(0)
    expect(model.view).toMatchObject({
      kind: 'refused',
      outcome: { reason: 'jira_setup_shell_unavailable' }
    })
  })

  it('requires explicit reopen after an older executor is refused during the secret-free open', async () => {
    const firstHop = fakeHost('a', 'runtime:fake-server')
    firstHop.setOpen({
      id: 'old-executor',
      ok: false,
      error: {
        code: 'jira_setup_update_needed',
        message: 'fake refusal',
        data: { jiraSetup: 'not-dispatched' }
      },
      _meta: { runtimeId: 'fake-runtime-a' }
    })
    await show('paired-a', firstHop.client)
    await open()
    await fillDraft()
    await act(async () => model.submit())
    expect(model.view).toMatchObject({
      kind: 'refused',
      outcome: { kind: 'nothing-sent', reason: 'jira_setup_update_needed' }
    })
    expect(firstHop.sent.map(({ method }) => method)).toEqual([JIRA_MOBILE_SETUP])
    expect(model.unresolved).toBeUndefined()
    expect(Boolean(model.draft.apiToken)).toBe(false)

    firstHop.setOpen({
      id: 'current-executor',
      ok: true,
      result: {
        executionHost: 'runtime:fake-server',
        source: firstHop.source,
        flowId,
        label: 'Same computer name'
      },
      _meta: { runtimeId: 'fake-runtime-a' }
    })
    await open()
    await fillDraft()
    await act(async () => model.submit())
    expect(firstHop.sent.map(({ method }) => method)).toEqual([
      JIRA_MOBILE_SETUP,
      JIRA_MOBILE_SETUP,
      JIRA_MOBILE_SETUP,
      'jira.connect'
    ])
    expect(model.view).toMatchObject({ kind: 'attempt', attempt: { outcome: 'connected' } })
  })

  it('drops typed input when a bridge stamp is replaced with no disconnect', async () => {
    const host = fakeHost('a')
    const replace = host.useBridge('original-fixture-stamp')
    await show('paired-a', host.client)
    await open()
    await fillDraft()
    await act(async () => replace('replacement-fixture-stamp'))
    expect(Boolean(model.draft.apiToken)).toBe(false)
    expect(model.view).toMatchObject({ kind: 'refused', outcome: { kind: 'nothing-sent' } })
    await open()
    expect(host.sent.map(({ envelope }) => envelope)).toEqual([
      { jiraSetupStamp: 'original-fixture-stamp' },
      { jiraSetupStamp: 'replacement-fixture-stamp' }
    ])
  })

  it('does one leased relay commit and keeps an unknown result across reopen and status', async () => {
    const host = fakeHost('a', 'runtime:fake-server')
    host.setCommit({
      id: 'fake',
      ok: true,
      result: { ok: false },
      _meta: { runtimeId: 'fake-runtime-a' }
    })
    await show('paired-a', host.client)
    await open()
    await fillDraft()
    await act(async () => model.submit())
    expect(host.sent.at(-1)).toMatchObject({
      method: 'jira.connect',
      envelope: {
        jiraSetupLease: lease,
        executionHost: 'runtime:fake-server',
        expectedRuntimeSource: host.source
      }
    })
    expect(Boolean(model.draft.apiToken)).toBe(false)
    expect(model.unresolved?.outcome).toBe('unknown')
    await act(async () => model.close())
    await open()
    await act(async () => model.check())
    expect(model.status).toBe('present')
    expect(model.unresolved?.outcome).toBe('unknown')
    expect(host.sent.filter((call) => call.method === 'jira.connect')).toHaveLength(1)
    expect(host.sent.at(-1)).toMatchObject({
      method: 'jira.status',
      envelope: {
        executionHost: 'runtime:fake-server',
        expectedRuntimeSource: host.source
      }
    })
    await act(async () => model.startNew())
    expect(model.warnBeforeStartingOver).toBe(true)
    expect(model.view.kind).toBe('attempt')
  })

  it('keeps a confirmed write confirmed when its scoped status read fails', async () => {
    const host = fakeHost('a')
    host.failStatus()
    await show('paired-a', host.client)
    await open()
    await fillDraft()
    await act(async () => model.submit())
    await act(async () => model.check())
    expect(model.status).toBe('unreachable')
    expect(model.view).toMatchObject({ kind: 'attempt', attempt: { outcome: 'connected' } })
    expect(host.sent.filter((call) => call.method === 'jira.connect')).toHaveLength(1)
  })

  it('keeps a rejected commit unresolved after one handoff on a current route', async () => {
    const host = fakeHost('a', 'runtime:fake-server')
    const reply = Promise.withResolvers<RpcResponse>()
    host.setCommit(reply.promise)
    await show('paired-a', host.client)
    await open()
    await fillDraft()
    await act(async () => {
      void model.submit()
    })
    expect(host.commitCounts).toEqual({ invoked: 1, handedOff: 1 })
    expect(model.view).toMatchObject({ kind: 'form', stage: 'sending' })

    await act(async () => reply.reject(new Error('fixture rejected after send')))
    expect(host.client.getState()).toBe('connected')
    expect(model.view).toMatchObject({ kind: 'attempt', attempt: { outcome: 'unknown' } })
    expect(model.unresolved?.outcome).toBe('unknown')
    expect(Boolean(model.draft.apiToken)).toBe(false)
    await act(async () => model.close())
    await open()
    expect(model.view).toMatchObject({ kind: 'attempt', attempt: { outcome: 'unknown' } })
    expect(model.unresolved?.outcome).toBe('unknown')
    await act(async () => model.submit())
    expect(host.commitCounts).toEqual({ invoked: 1, handedOff: 1 })
    expect(host.sent.map(({ method }) => method)).toEqual([
      JIRA_MOBILE_SETUP,
      JIRA_MOBILE_SETUP,
      JIRA_CONNECT
    ])
  })

  it('keeps a pre-handoff rejection out of the unresolved attempt history', async () => {
    const host = fakeHost('a')
    host.refuseCommitBeforeHandoff()
    await show('paired-a', host.client)
    await open()
    await fillDraft()
    await act(async () => model.submit())
    expect(host.commitCounts).toEqual({ invoked: 1, handedOff: 0 })
    expect(model.view).toMatchObject({ kind: 'refused', outcome: { kind: 'nothing-sent' } })
    expect(model.unresolved).toBeUndefined()
    expect(Boolean(model.draft.apiToken)).toBe(false)
  })

  it('accepts no-dispatch evidence only from the pinned first hop or the bound native bridge', async () => {
    const host = fakeHost('a', 'runtime:fake-server')
    const refusal = {
      id: 'fake',
      ok: false as const,
      error: {
        code: 'jira_setup_destination_changed',
        message: '',
        data: { jiraSetup: 'not-dispatched' }
      }
    }
    host.setCommit({ ...refusal, _meta: { runtimeId: 'fake-runtime-a' } })
    await show('paired-a', host.client)
    await open()
    await fillDraft()
    await act(async () => model.submit())
    expect(model.view).toMatchObject({ kind: 'refused', outcome: { kind: 'not-dispatched' } })
    expect(model.unresolved).toBeUndefined()

    host.setCommit({ ...refusal, _meta: { runtimeId: host.source.runtimeId } })
    await open()
    await fillDraft()
    await act(async () => model.submit())
    expect(model.unresolved?.outcome).toBe('unknown')

    const bridged = fakeHost('b')
    bridged.useBridge('fixture-stamp')
    bridged.setCommit(refusal)
    await show('paired-b', bridged.client)
    await open()
    await fillDraft()
    await act(async () => model.submit())
    expect(model.view).toMatchObject({ kind: 'refused', outcome: { kind: 'nothing-sent' } })
    expect(model.unresolved).toBeUndefined()
  })

  it('keeps an in-flight attempt unresolved when the paired id is reused by another installation', async () => {
    const first = fakeHost('a')
    const replacement = fakeHost('b')
    const delayed = Promise.withResolvers<RpcResponse>()
    first.setCommit(delayed.promise)
    await show('paired-a', first.client)
    await open()
    await fillDraft()
    await act(async () => {
      void model.submit()
    })
    await show('paired-a', replacement.client)
    await act(async () =>
      delayed.resolve({
        id: 'fake',
        ok: true,
        result: { ok: true },
        _meta: { runtimeId: first.source.runtimeId }
      })
    )
    await open()
    await act(async () => model.check())
    // Another installation now answers for this paired id; reconnecting cannot check the attempt.
    expect(model.status).toBe('changed')
    expect(model.unresolved?.outcome).toBe('unknown')
    expect(first.sent.filter((call) => call.method === 'jira.connect')).toHaveLength(1)
    expect(replacement.sent).toHaveLength(0)
  })
})

describe('Jira setup recovery and naming', () => {
  it('names an unnamed local host with the phone’s own name for it', async () => {
    const host = fakeHost('a')
    host.openWith({ label: '' })
    await show('paired-a', host.client, 'Fixture desk')
    await open()
    expect(model.view).toMatchObject({ kind: 'form', destination: { label: 'Fixture desk' } })
    host.openWith({})
    await open()
    expect(model.view).toMatchObject({ kind: 'form', destination: { label: 'Fixture desk' } })
    host.openWith({ label: 'Published name' })
    await open()
    expect(model.view).toMatchObject({ kind: 'form', destination: { label: 'Published name' } })
  })

  it('offers Done only after a check finds a connection, and Done sends nothing', async () => {
    const host = fakeHost('a', 'runtime:fake-server')
    await leaveUnresolved(host)
    expect(model.done()).toBe(false)
    host.setJiraStatus({ connected: false })
    await act(async () => model.check())
    expect(model.status).toBe('absent')
    expect(model.done()).toBe(false)
    host.setJiraStatus({ connected: true })
    await act(async () => model.check())
    // A status read alone never settles the attempt.
    expect(model.status).toBe('present')
    expect(model.unresolved?.outcome).toBe('unknown')
    const before = methods(host)
    let accepted = false
    await act(async () => {
      accepted = model.done()
    })
    expect(accepted).toBe(true)
    expect(methods(host)).toEqual(before)
    expect(host.sent.filter(({ method }) => method === JIRA_CONNECT)).toHaveLength(1)
    expect(model.unresolved).toBeUndefined()
    expect(model.view.kind).toBe('closed')
    await open()
    expect(model.view.kind).toBe('form')
  })

  it('tells an unreadable saved credential apart from an unreachable computer', async () => {
    const host = fakeHost('a', 'runtime:fake-server')
    await leaveUnresolved(host)
    host.setJiraStatus({ connected: true, credentialError: 'fixture unreadable' })
    await act(async () => model.check())
    expect(model.status).toBe('unreadable')
    expect(model.done()).toBe(false)
    host.setState('disconnected')
    await act(async () => model.check())
    expect(model.status).toBe('unreachable')
    host.setState('connected')
    host.replaceInstallation()
    await act(async () => model.check())
    expect(model.status).toBe('changed')
  })

  it('says the connection was lost and keeps site and email but not the token', async () => {
    const host = fakeHost('a')
    await show('paired-a', host.client)
    await open()
    await fillDraft()
    await act(async () => host.setState('disconnected'))
    expect(model.view).toMatchObject({
      kind: 'refused',
      outcome: { kind: 'nothing-sent', reason: 'jira_setup_connection_lost' },
      destination: { label: 'Same computer name' }
    })
    expect(model.draft).toEqual({ siteUrl: '', email: '', apiToken: '' })
    await act(async () => host.setState('connected'))
    await open()
    expect(model.view).toMatchObject({ kind: 'form', stage: 'editing' })
    expect(model.draft).toEqual({
      siteUrl: 'fixture.invalid',
      email: 'fixture@example.invalid',
      apiToken: ''
    })
  })

  it('refuses before the form opens without a destination, and keeps nothing for another host', async () => {
    const host = fakeHost('a')
    await show('paired-a', host.client)
    await open()
    await fillDraft()
    await act(async () => host.setState('disconnected'))
    await open()
    expect(model.view).toMatchObject({
      kind: 'refused',
      outcome: { reason: 'jira_setup_connection_lost' }
    })
    expect(model.view).not.toHaveProperty('destination')
    const other = fakeHost('b')
    await show('paired-b', other.client)
    await open()
    expect(model.draft).toEqual({ siteUrl: '', email: '', apiToken: '' })
  })

  it('keeps the unresolved record until a new token is handed off', async () => {
    const host = fakeHost('a', 'runtime:fake-server')
    await leaveUnresolved(host)
    const earlier = model.unresolved
    await act(async () => model.startNew())
    await act(async () => model.startNew())
    expect(model.view.kind).toBe('form')
    expect(model.unresolved).toBe(earlier)
    await act(async () => model.close())
    expect(model.unresolved).toBe(earlier)

    // A new handoff that the first hop proves was never dispatched restores the earlier record.
    host.setCommit({
      id: 'fake',
      ok: false,
      error: { code: 'jira_setup_expired', message: '', data: { jiraSetup: 'not-dispatched' } },
      _meta: { runtimeId: 'fake-runtime-a' }
    })
    await open()
    await act(async () => model.startNew())
    await act(async () => model.startNew())
    await fillDraft()
    await act(async () => model.submit())
    expect(model.view).toMatchObject({ kind: 'refused', outcome: { kind: 'not-dispatched' } })
    expect(model.unresolved).toBe(earlier)

    const pending = Promise.withResolvers<RpcResponse>()
    host.setCommit(pending.promise)
    await open()
    await act(async () => model.startNew())
    await act(async () => model.startNew())
    await fillDraft()
    await act(async () => {
      void model.submit()
    })
    expect(model.unresolved).not.toBe(earlier)
    expect(model.unresolved?.outcome).toBe('unknown')
    await act(async () =>
      pending.resolve({
        id: 'fake',
        ok: true,
        result: { ok: true },
        _meta: { runtimeId: 'fake-runtime-a' }
      })
    )
    expect(model.unresolved).toBeUndefined()
  })
})
