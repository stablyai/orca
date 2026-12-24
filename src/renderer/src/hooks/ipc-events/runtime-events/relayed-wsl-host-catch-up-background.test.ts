// QA: a Mac following a paired machine's WSL host ended and reopened its streams every 2 minutes,
// and each reopened stream's catch-up (workspaces, bots, settings: 18 reads) reached the host as a
// person's use, so the host never idled. Those reads are the window's own: tagged background, and
// a person's read of the host stays use.
import { afterEach, expect, it, vi } from 'vitest'
import type { RpcMethodName } from '../../../../../shared/rpc-contract/rpc-params-catalog.generated'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  provideFocusedHostEnvironmentId,
  RELAYED_CATCH_UP_READ_MS
} from '@/runtime/rpc/calls/runtime-rpc-background-read'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { createRelayedStreamFollower, type FollowedStream } from './relayed-wsl-host-client-events'

vi.mock('@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-host-catalog', () => ({
  relistRelayedWslHostAfterRefusal: vi.fn(),
  relistRelayedWslHostAfterWake: vi.fn()
}))

const RELAYED = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: 'win',
  hostEnvironmentId: 'wsl:bots1'
})
const target = { kind: 'environment' as const, environmentId: RELAYED }
const sent = new Array<{ method: string; background?: boolean }>()

function stubHost(userActing: boolean): void {
  vi.stubGlobal('navigator', { userActivation: { isActive: userActing } })
  vi.stubGlobal('window', {
    api: {
      runtimeEnvironments: {
        call: async (request: { method: string; background?: boolean }) => {
          sent.push({ method: request.method, background: request.background })
          return { id: request.method, ok: true, result: {}, _meta: { runtimeId: 'bots1' } }
        }
      }
    }
  })
}

const read = (method: RpcMethodName) =>
  callRuntimeRpc(target, method, undefined, { skipCompatibilityCheck: true })

async function admitStream(follow: ReturnType<typeof createRelayedStreamFollower>): Promise<void> {
  let followed: FollowedStream | null = null
  await follow(RELAYED, { onError: () => {}, onClose: () => {} }, (stream) => {
    followed = stream
    return Promise.resolve({ unsubscribe: () => {} })
  })
  followed!.onReady()
}

afterEach(() => {
  sent.length = 0
  vi.useRealTimers()
  vi.unstubAllGlobals()
  provideFocusedHostEnvironmentId(() => null)
})

it('tags a reopened stream’s catch-up reads background, and a person’s read stays use', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  stubHost(false)
  const catchUps = new Array<Promise<unknown>>()
  const follow = createRelayedStreamFollower(
    () => catchUps.push(Promise.all([read('bots.list'), read('repo.list'), read('ui.get')])),
    () => catchUps.push(read('ui.get'))
  )
  await admitStream(follow)
  // The stream ended and reopened, as on QA's 2-minute churn.
  vi.advanceTimersByTime(2 * 60_000)
  await admitStream(follow)
  await Promise.all(catchUps)
  expect(sent.map((call) => call.background)).toEqual([true, true, true, true])

  // A person clicks this host's workspace meanwhile: that read is use.
  stubHost(true)
  provideFocusedHostEnvironmentId(() => RELAYED)
  await read('worktree.list')
  expect(sent.at(-1)).toMatchObject({ method: 'worktree.list' })
  expect(sent.at(-1)?.background).toBeFalsy()

  // Long after the catch-up, any read is counted again unless its caller tags it.
  stubHost(false)
  vi.advanceTimersByTime(RELAYED_CATCH_UP_READ_MS)
  await read('repo.list')
  expect(sent.at(-1)).toMatchObject({ method: 'repo.list' })
  expect(sent.at(-1)?.background).toBeFalsy()
})

it('keeps a write, an unlisted read and a wake inside the catch-up window counted', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  stubHost(false)
  const follow = createRelayedStreamFollower(
    () => {},
    () => {}
  )
  await admitStream(follow)
  await admitStream(follow)
  // A menu accelerator's write, with focus on another host so no gesture names this one.
  await callRuntimeRpc(target, 'worktree.create', { name: 'x' }, { skipCompatibilityCheck: true })
  await read('terminal.list')
  await callRuntimeRpc(target, 'repo.list', undefined, {
    skipCompatibilityCheck: true,
    wake: true
  })
  // The catch-up read in the same window is still the window's own.
  await read('repo.list')
  expect(sent.map((call) => [call.method, call.background ?? false])).toEqual([
    ['worktree.create', false],
    ['terminal.list', false],
    ['repo.list', false],
    ['repo.list', true]
  ])
})

it('tags the bot views’ re-reads when a relayed host’s stream comes back (QA’s 2-minute burst)', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  stubHost(false)
  const methods: RpcMethodName[] = [
    'bots.chats.own',
    'bots.upNext.unseen',
    'bots.groups.list',
    'bots.chatTree'
  ]
  const catchUps = new Array<Promise<unknown>>()
  const follow = createRelayedStreamFollower(
    () => catchUps.push(Promise.all(methods.map(read))),
    () => {}
  )
  await admitStream(follow)
  vi.advanceTimersByTime(2 * 60_000)
  await admitStream(follow)
  await Promise.all(catchUps)
  expect(sent).toEqual(methods.map((method) => ({ method, background: true })))
})
