import { expect, it } from 'vitest'
import { testOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import { createRootDispatch } from '../../orchestration/db/root-dispatch-test-fixture'
import { createOrchestrationRpcHarness } from './orchestration/rpc-test-harness'
import { reassignNoticeFields } from './bots-items-reassign-notice'

it('keeps a linked worker on another coordinator’s terminal out of the reassign notice', () => {
  const harness = createOrchestrationRpcHarness()
  const { db, runtime } = harness.setup(false)
  try {
    const chatId = testOrcaSessionId('11111111-1111-4111-8111-111111111111')
    const bot = makeTestBot({ chatSessionId: chatId })
    const writer = { bot, actor: { kind: 'bot' as const, botId: bot.id, chatId } }
    const caller = {
      address: `orca_session_id:${chatId}`,
      orcaSessionId: chatId,
      sessionId: chatId,
      terminalHandle: null,
      paneKey: null,
      workspaceId: bot.folderWorkspaceId
    }
    const owned = db.createRun({
      objective: 'own',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: chatId
    })
    const foreign = db.createRun({
      objective: 'other',
      coordinatorHandle: 'term_private',
      coordinatorPaneKey: 'pane_private'
    })
    const links = [owned, foreign].map((run) => ({
      kind: 'dispatch' as const,
      ref: createRootDispatch(
        db,
        db.createTask({ runId: run.id, spec: 'work' }).id,
        `term_${run.id}`
      ).id,
      state: 'working' as const,
      title: run === foreign ? 'private title' : 'own work',
      latest: null,
      startedAt: null,
      settledAt: null,
      host: null,
      report: null,
      pr: null
    }))
    const movedTo = { botId: bot.id, chatId: '22222222-2222-4222-8222-222222222222' }
    const { reassignNotice } = reassignNoticeFields(
      { runtime, orchestrationCaller: caller },
      writer,
      { movedTo },
      { ownerBotId: bot.id, chatId: movedTo.chatId },
      links
    )
    expect(reassignNotice?.workers).toEqual([
      {
        dispatchId: links[0]!.ref,
        state: 'working',
        title: 'own work',
        runId: owned.id,
        destination: { kind: 'chat', chatId }
      }
    ])
    const encoded = JSON.stringify(reassignNotice)
    for (const privateValue of [
      foreign.id,
      links[1]!.ref,
      'private title',
      'term_private',
      'pane_private'
    ]) {
      expect(encoded).not.toContain(privateValue)
    }
  } finally {
    harness.cleanup()
  }
})
