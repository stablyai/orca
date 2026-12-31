import { afterEach, expect, it } from 'vitest'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { HOST_TEST_LOCATION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { makeTestBot } from '../core/bot.test-fixture'
import { stopPausedBot } from './bot-pause-stop'
import { pausedBotOfChat, releaseHeldBotMail } from './bot-paused-mail'

const CHAT = '00000000-0000-4000-8000-0000000000a1'
let dispose: (() => Promise<void>) | undefined
afterEach(async () => {
  await dispose?.()
  dispose = undefined
})

async function pausableChat() {
  const bot = makeTestBot({ folderWorkspaceId: 'pip-home', chatSessionId: CHAT })
  const db = new OrchestrationDb(':memory:')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pausing reads only the bots, the workers and the mail redrive.
  const runtime = {
    parts: {
      bots: { records: { list: () => [bot] } },
      orchestration: { getOrchestrationDb: () => db },
      mail: { structuredSessionMail: { redrive: () => {} } }
    }
  } as unknown as OrcaRuntimeService
  const rig = await createQueuedMessageTestRig({
    sessionId: CHAT,
    location: {
      ...HOST_TEST_LOCATION,
      workspaceId: folderWorkspaceKey('pip-home'),
      workspaceKind: 'folder'
    },
    hostDeps: { chatPaused: (id, founding) => pausedBotOfChat(runtime, id, founding) !== null }
  })
  setStructuredAgentSessionHost(rig.host)
  dispose = async () => {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
    db.close()
  }
  return { bot, runtime, rig }
}

it('stops the running turn on pause and starts nothing until the bot is resumed', async () => {
  const { bot, runtime, rig } = await pausableChat()
  await rig.workingSend()
  const queued = rig.send('then this', 'queue-if-active')
  await queued.result
  expect(rig.cancelTurn).not.toHaveBeenCalled()

  bot.paused = true
  await stopPausedBot(runtime, bot)
  expect(rig.cancelTurn).toHaveBeenCalledOnce()

  const fence = rig.store.getRecord(CHAT)!.lease.runtimeFence
  const typed = rig.send('and now this', undefined, { fence })
  expect(await typed.result).toMatchObject({
    ok: false,
    refusal: { code: 'agent_session_operation_invalid', details: { reason: 'botPaused' } }
  })
  expect(await rig.submission(typed.id, CHAT)).toBeUndefined()
  expect(await rig.resume()).toMatchObject({
    ok: false,
    refusal: { details: { reason: 'botPaused' } }
  })
  expect(await rig.drafts(CHAT)).toEqual([{ messageId: queued.id, state: 'waiting' }])

  bot.paused = false
  releaseHeldBotMail(runtime, bot)
  const again = rig.send('and now this', undefined, { fence })
  expect(await again.result).toMatchObject({ ok: true })
})
