// Costly-regression tests for pendingAgentSwitch owner preservation across failed competing writes (M6)
// and conditional token release at settlement / failed-compensation outage (L6.1).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { journalOpenRefusal } from '../native-chat/agent-session-journal/replay/journal-open-failure'
import { HOST_TEST_SESSION as SESSION } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { botChatFor } from './external-conversation-bots'
import {
  claimPendingSwitchOwner,
  isPendingSwitchOwner,
  releasePendingSwitchOwner,
  removeLink
} from './external-conversation-links'
import { writeLinkFact } from './external-conversation-link-writes'
import {
  BOT_ID,
  createAgentSwitchHarness,
  settleInitialTurn,
  SLACK_THREAD,
  WORKTREE_ID
} from './external-conversation-bot-agent-switch.test-fixture'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!()
  }
})

const createHarness = (options?: Parameters<typeof createAgentSwitchHarness>[1]) =>
  createAgentSwitchHarness(cleanups, options)

const diskFullRefusal = () =>
  ({
    ok: false as const,
    refusal: journalOpenRefusal(Object.assign(new Error('disk full'), { code: 'SQLITE_FULL' }))
  }) as const

describe('pendingAgentSwitch rollback ownership across failed writes and settlement release', () => {
  it('preserves rollback owner when a competing adoptRun or removeLink fails before mutating the workspace (M6)', async () => {
    const h = await createHarness({ initialAgent: 'claude' })
    await settleInitialTurn(h)
    const baseFence = h.rig.store.getRecord(SESSION)?.providerSwitchedAtFence
    const priorGemini = {
      agent: 'gemini' as const,
      ...(baseFence !== undefined ? { baseFence } : {})
    }
    const codexMarker = {
      agent: 'codex' as const,
      ...(baseFence !== undefined ? { baseFence } : {})
    }
    h.setBot({ agent: 'codex', launch: { model: 'gpt-6.2-sol' } })

    // 1) Competing adoptRun throws inside updateFolderWorkspace before changing the link -> refusal still rolls back.
    writeLinkFact(h.linkStore, SLACK_THREAD, { pendingAgentSwitch: priorGemini })
    vi.spyOn(h.rig.host, 'send').mockImplementationOnce(async (_caller, params) => {
      params.beforeRun?.()
      expect(h.link()?.pendingAgentSwitch).toEqual(codexMarker)
      const failOnce = vi.spyOn(h.linkStore, 'updateFolderWorkspace').mockImplementationOnce(() => {
        throw new Error('folder_setter_unavailable')
      })
      expect(
        h.seam.adoptRun(
          SLACK_THREAD,
          {
            worktreeId: WORKTREE_ID,
            sessionId: 'competing-automation-session',
            agent: 'claude',
            bot: { kind: 'bot', botId: BOT_ID }
          },
          'Failed competing adoption'
        )
      ).toBe(false)
      failOnce.mockRestore()
      expect(h.link()?.sessionId).toBe(SESSION)
      expect(h.link()?.pendingAgentSwitch).toEqual(codexMarker)
      return diskFullRefusal()
    })

    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-m6-failed-adopt-rollback', {
        text: 'Rollback survives failed competing adoption'
      })
    ).toEqual({ outcome: 'refused', reason: 'disk_full' })
    expect(h.link()?.sessionId).toBe(SESSION)
    expect(h.link()?.pendingAgentSwitch).toEqual(priorGemini)

    // 2) Competing removeLink throws inside updateFolderWorkspace before mutating -> refusal still rolls back.
    writeLinkFact(h.linkStore, SLACK_THREAD, { pendingAgentSwitch: undefined })
    vi.spyOn(h.rig.host, 'send').mockImplementationOnce(async (_caller, params) => {
      params.beforeRun?.()
      expect(h.link()?.pendingAgentSwitch).toEqual(codexMarker)
      const failOnce = vi.spyOn(h.linkStore, 'updateFolderWorkspace').mockImplementationOnce(() => {
        throw new Error('folder_remove_setter_unavailable')
      })
      expect(() => removeLink(h.linkStore, SLACK_THREAD)).toThrow(
        'folder_remove_setter_unavailable'
      )
      failOnce.mockRestore()
      expect(h.link()?.sessionId).toBe(SESSION)
      return diskFullRefusal()
    })

    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-m6-failed-remove-rollback', {
        text: 'Rollback survives failed removeLink'
      })
    ).toEqual({ outcome: 'refused', reason: 'disk_full' })
    expect(h.link()?.sessionId).toBe(SESSION)
    expect(h.link()?.pendingAgentSwitch).toBeUndefined()
  })

  it('preserves rollback owner when a missing-folder adoptRun or silent no-op removeLink writes nothing (M6 residual)', async () => {
    const h = await createHarness({ initialAgent: 'claude' })
    await settleInitialTurn(h)
    const baseFence = h.rig.store.getRecord(SESSION)?.providerSwitchedAtFence
    const codexMarker = {
      agent: 'codex' as const,
      ...(baseFence !== undefined ? { baseFence } : {})
    }
    h.setBot({ agent: 'codex', launch: { model: 'gpt-6.2-sol' } })

    // 1) Missing destination folder in same-bot adoptRun (no mocked setter): setter silently writes nothing,
    //    writeLink throws external_conversation_link_unwritten without revoking the original owner, and refusal rolls back.
    vi.spyOn(h.rig.host, 'send').mockImplementationOnce(async (_caller, params) => {
      params.beforeRun?.()
      expect(h.link()?.pendingAgentSwitch).toEqual(codexMarker)
      expect(
        h.seam.adoptRun(
          SLACK_THREAD,
          {
            worktreeId: folderWorkspaceKey('missing'),
            sessionId: 'missing-folder-session',
            agent: 'claude',
            bot: { kind: 'bot', botId: BOT_ID }
          },
          'Missing folder adoption'
        )
      ).toBe(false)
      expect(h.link()?.sessionId).toBe(SESSION)
      expect(h.link()?.pendingAgentSwitch).toEqual(codexMarker)
      return diskFullRefusal()
    })

    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-m6-missing-folder-adopt', {
        text: 'Rollback survives missing-folder adoptRun'
      })
    ).toEqual({ outcome: 'refused', reason: 'disk_full' })
    expect(h.link()?.sessionId).toBe(SESSION)
    expect(h.link()?.pendingAgentSwitch).toBeUndefined()

    // 2) Silent no-op removeLink (setter returns without removing the link): owner is preserved and refusal rolls back.
    vi.spyOn(h.rig.host, 'send').mockImplementationOnce(async (_caller, params) => {
      params.beforeRun?.()
      expect(h.link()?.pendingAgentSwitch).toEqual(codexMarker)
      const noopOnce = vi
        .spyOn(h.linkStore, 'updateFolderWorkspace')
        .mockImplementationOnce(() => undefined)
      removeLink(h.linkStore, SLACK_THREAD)
      noopOnce.mockRestore()
      expect(h.link()?.sessionId).toBe(SESSION)
      expect(h.link()?.pendingAgentSwitch).toEqual(codexMarker)
      return diskFullRefusal()
    })

    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-m6-silent-noop-remove', {
        text: 'Rollback survives silent no-op removeLink'
      })
    ).toEqual({ outcome: 'refused', reason: 'disk_full' })
    expect(h.link()?.sessionId).toBe(SESSION)
    expect(h.link()?.pendingAgentSwitch).toBeUndefined()
  })

  it('releases ownership tokens conditionally on settlement and failed compensation without touching durable state (L6.1)', async () => {
    const h = await createHarness({ initialAgent: 'claude' })
    await settleInitialTurn(h)
    const baseFence = h.rig.store.getRecord(SESSION)?.providerSwitchedAtFence
    const codexMarker = {
      agent: 'codex' as const,
      ...(baseFence !== undefined ? { baseFence } : {})
    }
    const peekNextToken = (): number => {
      const probe = claimPendingSwitchOwner(h.linkStore, SLACK_THREAD)
      releasePendingSwitchOwner(h.linkStore, SLACK_THREAD, probe)
      return probe + 1
    }

    // 1) Conditional token release preserves newer owners and keeps the per-store sequence monotonic.
    const token1 = claimPendingSwitchOwner(h.linkStore, SLACK_THREAD)
    const token2 = claimPendingSwitchOwner(h.linkStore, SLACK_THREAD)
    expect(token2).toBeGreaterThan(token1)
    releasePendingSwitchOwner(h.linkStore, SLACK_THREAD, token1)
    expect(isPendingSwitchOwner(h.linkStore, SLACK_THREAD, token2)).toBe(true)
    releasePendingSwitchOwner(h.linkStore, SLACK_THREAD, token2)
    expect(isPendingSwitchOwner(h.linkStore, SLACK_THREAD, token2)).toBe(false)
    expect(peekNextToken()).toBeGreaterThan(token2)

    // 2) Accepted delivery releases its ownership token at settlement while leaving durable pendingAgentSwitch intact.
    h.setBot({ agent: 'codex', launch: { model: 'gpt-6.2-sol' } })
    const origSend = h.rig.host.send.bind(h.rig.host)
    const acceptedToken = peekNextToken()
    let sawActiveOwnerAtBeforeRun = false
    vi.spyOn(h.rig.host, 'send').mockImplementationOnce(async (caller, params) =>
      origSend(caller, {
        ...params,
        beforeRun: () => {
          params.beforeRun?.()
          sawActiveOwnerAtBeforeRun = isPendingSwitchOwner(h.linkStore, SLACK_THREAD, acceptedToken)
        }
      })
    )
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-l61-accepted-release', {
        text: 'Accepted delivery releases token'
      })
    ).toEqual({ outcome: 'accepted' })
    expect(sawActiveOwnerAtBeforeRun).toBe(true)
    expect(h.link()?.pendingAgentSwitch).toEqual(codexMarker)
    expect(isPendingSwitchOwner(h.linkStore, SLACK_THREAD, acceptedToken)).toBe(false)

    // 3) Ambiguous post-beforeRun throw releases its ownership token at settlement and leaves durable state intact.
    writeLinkFact(h.linkStore, SLACK_THREAD, { pendingAgentSwitch: undefined })
    const uncertainToken = peekNextToken()
    let sawActiveOwnerBeforeTransportThrow = false
    vi.spyOn(h.rig.host, 'send').mockImplementationOnce(async (_caller, params) => {
      params.beforeRun?.()
      sawActiveOwnerBeforeTransportThrow = isPendingSwitchOwner(
        h.linkStore,
        SLACK_THREAD,
        uncertainToken
      )
      throw new Error('transport_lost_after_before_run')
    })
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-l61-uncertain-throw', {
        text: 'Transport error after beforeRun'
      })
    ).toEqual({ outcome: 'unknown', reason: 'writer_failed' })
    expect(sawActiveOwnerBeforeTransportThrow).toBe(true)
    expect(h.link()?.pendingAgentSwitch).toEqual(codexMarker)
    expect(isPendingSwitchOwner(h.linkStore, SLACK_THREAD, uncertainToken)).toBe(false)

    // 4) Outage failing both writeLinkFact workspace read and undo lookup releases the claimed token cleanly.
    writeLinkFact(h.linkStore, SLACK_THREAD, { pendingAgentSwitch: undefined })
    const chat = await botChatFor(
      h.linkStore,
      h.host.bots,
      SLACK_THREAD,
      { kind: 'bot', botId: BOT_ID },
      { deliveryId: 'd-l61-outage' }
    )
    const record = h.rig.store.getRecord(SESSION)!
    const resolvedForOutage = 'botSwitch' in chat ? chat.botSwitch?.resolve(record) : undefined
    const outageToken = peekNextToken()
    let initialFindDone = false
    const origGetFolders = h.linkStore.getFolderWorkspaces!.bind(h.linkStore)
    const foldersSpy = vi.spyOn(h.linkStore, 'getFolderWorkspaces').mockImplementation(() => {
      if (!initialFindDone) {
        initialFindDone = true
        return origGetFolders()
      }
      throw new Error('outage_during_write_and_undo')
    })
    const getFolderSpy = vi.spyOn(h.linkStore, 'getFolderWorkspace').mockImplementation(() => {
      throw new Error('outage_during_write_and_undo')
    })
    expect(() => resolvedForOutage?.commitPending?.()).toThrow('outage_during_write_and_undo')
    foldersSpy.mockRestore()
    getFolderSpy.mockRestore()
    expect(h.link()?.pendingAgentSwitch).toBeUndefined()
    expect(isPendingSwitchOwner(h.linkStore, SLACK_THREAD, outageToken)).toBe(false)
  })
})
