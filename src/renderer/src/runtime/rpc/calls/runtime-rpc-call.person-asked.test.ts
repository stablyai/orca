// #78581: only an explicit act may reconnect a WSL host whose server crashed. A click near a call is
// not one: a stream or resync sent just after it would otherwise spend the host's few attempts.
import { afterEach, expect, it, vi } from 'vitest'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import { settleLostSync } from '../../../store/slices/worktrees/create/local-base-ref-local-only-sync-calls'
import { runtimeEnvironmentCapabilityProof } from '../compatibility/runtime-capability-proof'
import { clearRuntimeCompatibilityCache } from '../compatibility/runtime-compatibility-cache'
import { subscribeRuntimeEnvironment } from '../environment-revisions/runtime-environment-pairing-refresh'
import { provideFocusedHostEnvironmentId } from './runtime-rpc-background-read'
import { callRuntimeRpc } from './runtime-rpc-call'

const target = { kind: 'environment' as const, environmentId: 'wsl:ubuntu' }
type Sent = { method: string; wake?: boolean; personAsked?: boolean }

/** The user is clicking in this host's own workspace the whole time. */
function stubHostTheUserActsOn(): Sent[] {
  const sent: Sent[] = []
  const answer = ({ method, wake, personAsked }: Sent) => {
    sent.push({ method, wake, personAsked })
    return {
      id: method,
      ok: true,
      result:
        method === 'status.get'
          ? { runtimeId: 'wsl', protocolVersion: RUNTIME_PROTOCOL_VERSION }
          : { status: 'synced' },
      _meta: { runtimeId: 'wsl' }
    }
  }
  provideFocusedHostEnvironmentId(() => target.environmentId)
  vi.stubGlobal('navigator', { userActivation: { isActive: true } })
  vi.stubGlobal('window', {
    api: {
      runtimeEnvironments: {
        call: async (request: Sent) => answer(request),
        subscribe: async (
          request: Sent,
          callbacks: { onResponse: (response: unknown) => void }
        ) => {
          callbacks.onResponse(answer(request))
          return { unsubscribe: () => {}, sendBinary: () => {} }
        },
        cancelSubscription: async () => {}
      }
    }
  })
  return sent
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  provideFocusedHostEnvironmentId(() => null)
  clearRuntimeCompatibilityCache()
})

it('lets a call sent just after a click wake an idle host, never reconnect a crashed one', async () => {
  const sent = stubHostTheUserActsOn()
  await callRuntimeRpc(target, 'repo.list')
  expect(sent).toEqual([
    { method: 'status.get', wake: true },
    { method: 'repo.list', wake: true }
  ])
})

it('says a person asked on an explicit act, its probe included, abortable or not', async () => {
  const sent = stubHostTheUserActsOn()
  await callRuntimeRpc(target, 'repo.clone', undefined, { wake: true })
  await callRuntimeRpc(target, 'repo.create', undefined, {
    wake: true,
    signal: new AbortController().signal
  })
  expect(sent).toEqual([
    { method: 'status.get', wake: true, personAsked: true },
    { method: 'repo.clone', wake: true, personAsked: true },
    { method: 'repo.create', wake: true, personAsked: true }
  ])
})

it('says so on the status read a workspace deletion sends first', async () => {
  const sent = stubHostTheUserActsOn()
  await runtimeEnvironmentCapabilityProof(target.environmentId, 'browser.screencast.v1', 1_000, {
    wake: true
  })
  expect(sent).toEqual([{ method: 'status.get', wake: true, personAsked: true }])
})

it('never says so for a poll, a stream, or a check that runs on a timer', async () => {
  const sent = stubHostTheUserActsOn()
  await callRuntimeRpc(target, 'repo.list', undefined, { wake: true, background: true })
  await subscribeRuntimeEnvironment(
    { selector: target.environmentId, method: 'session.tabs.subscribe' },
    { onResponse: () => {} }
  )
  vi.useFakeTimers()
  const settled = settleLostSync({ runtimeTarget: target, worktreeId: 'w', repoId: 'r' }, 'op')
  await vi.advanceTimersByTimeAsync(1_000)
  await settled
  expect(sent.map(({ method }) => method)).toEqual([
    'status.get',
    'repo.list',
    'session.tabs.subscribe',
    'git.localBaseBranchSyncStatus'
  ])
  expect(sent.filter(({ personAsked }) => personAsked)).toEqual([])
})
