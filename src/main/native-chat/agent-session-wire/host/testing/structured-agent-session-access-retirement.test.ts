import { expect, it, vi } from 'vitest'
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { ProjectAgentAccessError } from '../../../../agent-launch/access/project-agent-access-error'
import { dispatchRejectedByTransientStartFailure } from '../../../../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'

it.each(['queued', 'queued with failure', 'no more input', 'provider hold'] as const)(
  'preserves accepted work and retires the denied child after the turn: %s',
  async (scenario) => {
    let allowed = true
    const rig = await createQueuedMessageTestRig({
      agent: 'claude',
      hostDeps: {
        assertAgentAccess: async () => {
          if (!allowed) {
            throw new ProjectAgentAccessError('synthetic project access denied')
          }
        }
      }
    })
    const stop = vi.spyOn(rig.host.collaboratorsForTests().lifetime, 'stopAgent')
    try {
      const first = await rig.workingSend()
      await rig.settleAccepted(first, 'opening')
      const identity = {
        provider: 'claude' as const,
        sessionId: THREAD,
        leafUuid: null,
        uuid: 'turn-access'
      }
      const turn = {
        kind: 'turn' as const,
        turnId: 'turn-access',
        userItemId: agentJournalSubmissionKey(first),
        startedAt: NOW
      }
      const placement = { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      await rig.journal().appendItem(identity, { ...turn, state: 'running' }, placement)
      expect((await rig.host.currentWork(SESSION))?.working()).toBe(true)
      const child = rig.host.collaboratorsForTests().sessions.get(SESSION)?.child
      allowed = false
      const denied = rig.send('must never reach provider')
      await denied.result
      expect(await rig.sendNow(denied.id)).toMatchObject({ ok: true })
      await eventually(async () =>
        expect(await rig.handoff(denied.id)).toMatchObject({
          dispatchState: 'rejected',
          rejection: { kind: 'projectAgentAccessDenied', neverReachedAgent: true }
        })
      )
      expect(dispatchRejectedByTransientStartFailure((await rig.handoff(denied.id))!)).toBe(false)
      expect(rig.host.collaboratorsForTests().sessions.get(SESSION)?.child).toBe(child)
      expect(child?.close).toBeFalsy()
      const queued =
        scenario === 'no more input' || scenario === 'provider hold'
          ? null
          : rig.send('queued input must receive an access refusal', 'queue-if-active')
      await queued?.result
      let held = scenario === 'provider hold'
      if (held) {
        rig.host.deps.adapter.holdsDispatch = () => held
      } else if (scenario !== 'queued') {
        stop.mockRejectedValueOnce(new Error('synthetic retirement failure'))
      }
      await rig
        .journal()
        .appendItem(
          identity,
          { ...turn, state: 'completed', completedAt: NOW + 1, outcome: 'success' },
          placement
        )
      if (queued) {
        await eventually(async () =>
          expect((await rig.handoff(queued.id))?.dispatchState).toBe('rejected')
        )
      }
      if (held) {
        // Let the final journal wake finish before the provider releases its hold without a row.
        const { serialize, sessions } = rig.host.collaboratorsForTests()
        expect(await serialize(SESSION, async () => sessions.get(SESSION)?.child)).toBe(child)
        expect(child?.close).toBeFalsy()
        held = false
        rig.host.publishWorkChanged(SESSION)
      }
      await eventually(() =>
        expect(rig.host.collaboratorsForTests().sessions.get(SESSION)?.child).toBeNull()
      )
    } finally {
      stop.mockRestore()
      await rig.dispose()
    }
  }
)
