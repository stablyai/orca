import type * as CodexRelay from '../codex-app-server-relay'
import { afterEach, expect, it, vi } from 'vitest'
import { activeProviderContext } from '../../../../shared/agent-session/conversation-context/agent-session-provider-context'
import { agentSessionRunPlacement } from '../../../../shared/agent-session/lifecycle/agent-session-run-placement'
import type { AgentChildWorkView } from '../../../../shared/agent-status/child-work/agent-status-child-work-view'
import * as hostData from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import { childRecord } from '../../../native-chat/agent-session-wire/recovery/testing/structured-agent-session-restart-resume.test-fixture'
import {
  disposeAccountMoveRigs,
  openAccountMoveRig
} from './codex-shared-server-account-move.test-fixture'
import * as relayed from './codex-shared-server-relayed.test-fixture'

vi.mock('../codex-app-server-relay', async (o) => {
  const fx = await import('./codex-shared-server-relayed.test-fixture')
  return fx.withScriptedRelay(await o<typeof CodexRelay>())
})
const [S, NOW] = [hostData.HOST_TEST_SESSION, hostData.HOST_TEST_NOW]
const relays = () => relayed.scriptedRelays()
afterEach(disposeAccountMoveRigs)

/** A pooled chat on A hits A's limit at its launch fence, is handed back to its daemon, and its
 *  kept agent is reattached at a later fence while B is selected. */
async function reattachedLimitedChat() {
  let clock = NOW
  let childWork: AgentChildWorkView[] = []
  const { B, state, rig, child, record, firstLease, handBack } = await openAccountMoveRig({
    sweep: async () => true,
    rig: {
      now: () => clock,
      usageLimitAutoContinue: {
        isEnabled: () => true,
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {}
      },
      hostDeps: {
        statusSink: { publish: () => {}, forget: () => {}, readChildWork: () => childWork }
      }
    }
  })
  await rig.host.setSessionTabVisibility(S, true)
  await eventually(() => expect(child()?.phase).toBe('ready'))
  const a = relays()[0]!
  const launchFence = record().lease.runtimeFence
  const { server } = await firstLease()
  const thread = activeProviderContext(record()).head!.handle.nativeId
  await appendUsageLimitedTurn(rig.journal(), { fence: launchFence, resetsAt: NOW + 60_000 })
  // A helper that settled after the limited root turn ended.
  childWork = [childRecord({ id: 'helper', kind: 'agent', state: 'done', settledAt: NOW + 1 })]
  await handBack(server, true)
  state.home = B
  expect(await rig.host.mutations.rebindKeptAgent(S)).toBe('attached')
  await eventually(() => expect(child()?.phase).toBe('ready'))
  const placement = agentSessionRunPlacement(record())
  expect(placement).toMatchObject({ kind: 'relayed', fence: child()!.fence, launchFence })
  expect(child()!.fence).toBeGreaterThan(launchFence)
  const turnStarts = (r: relayed.ScriptedRelay | undefined) =>
    (r?.payloads ?? []).filter((p) => p.method === 'turn/start' && p.params?.threadId === thread)
      .length
  const startsOnA = turnStarts(a)
  return {
    rig,
    record,
    /** Turns started on the exhausted account's agent and on a new agent since the reattach. */
    starts: () => ({ a: turnStarts(a) - startsOnA, b: turnStarts(relays()[1]) }),
    advance: async (ms: number) => {
      clock += ms
      await rig.host.usageLimitContinue.tick()
      await relayed.settleTurns()
    }
  }
}

it.skipIf(process.platform === 'win32')(
  'continues a reattached limited chat once on the selected account, not its exhausted one',
  async () => {
    const chat = await reattachedLimitedChat()
    try {
      await chat.advance(1_000)
      await chat.advance(20_000)
      await eventually(() => expect(chat.starts()).toEqual({ a: 0, b: 1 }))
      expect(chat.record().launchedAccount).toMatchObject({ accountId: 'B' })
    } finally {
      await chat.rig.dispose()
    }
  },
  20_000
)

it.skipIf(process.platform === 'win32')(
  "holds a reattached limited chat on its account until that account's reset while its agent has open work",
  async () => {
    const chat = await reattachedLimitedChat()
    try {
      chat.rig.host.deps.adapter.holdsDispatch = () => true
      await chat.advance(1_000)
      await chat.advance(20_000)
      const schedule = () => chat.rig.host.readUsageLimitContinue(S)
      await eventually(async () =>
        expect(await schedule()).toMatchObject({ resetsAt: NOW + 60_000, state: 'scheduled' })
      )
      expect((await schedule())?.continueAt).toBeUndefined()
      expect(chat.starts()).toEqual({ a: 0, b: 0 })
    } finally {
      await chat.rig.dispose()
    }
  },
  20_000
)
