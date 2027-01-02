// A chat a person goes on in after its task must not work on GitHub under the bot's name.
import { expect, it, onTestFinished, vi } from 'vitest'
import {
  caller,
  RANGER_THREAD,
  sessionsOf,
  setupBotMail,
  WORKER
} from '../../runtime/rpc/methods/orchestration/messaging/bot-recipient.test-fixture'
import { createOrchestrationRpcHarness } from '../../runtime/rpc/methods/orchestration/rpc-test-harness'
import { insertStartingDispatchContextRow } from '../../runtime/orchestration/db/dispatch-row-writer'
import { structuredWorkerProcessIncarnation } from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-incarnation'
import { botChatHostDeps } from '../../runtime/session-tabs/chat/bot-chat-host-deps'
import { botOfWorkerChat } from './bot-of-worker-chat'
import { noteChatStart } from './started-github-account'

vi.mock(
  '../chats/bot-session-tabs',
  async () =>
    (await import('../../runtime/rpc/methods/orchestration/messaging/bot-recipient.test-fixture'))
      .botSessionTabsMock
)

it('finds the bot of a worker, and whether its task is still open', async () => {
  const harness = createOrchestrationRpcHarness()
  onTestFinished(() => harness.cleanup())
  const { db, runtime } = setupBotMail(harness)
  const worker = () => {
    const found = botOfWorkerChat(runtime.parts.bots, runtime.parts.orchestration, WORKER)
    return found && [found.bot.id, found.working]
  }
  const run = db.runs.createRun({
    objective: 'Ranger run',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: caller(RANGER_THREAD).orcaSessionId
  })
  const task = db.tasks.createTask({ runId: run.id, spec: 'read the guide' })
  const id = 'ctx_guide'
  insertStartingDispatchContextRow(db.db, {
    id,
    runId: run.id,
    taskId: task.id,
    contractVersion: 1,
    launchTokenHash: null,
    depth: 1,
    priorFailures: 0,
    creatorOrcaSessionId: caller(RANGER_THREAD).orcaSessionId
  })
  const runsIn = (process: string | null) =>
    db.db
      .prepare(
        "UPDATE dispatch_contexts SET status = 'dispatched', assignee_orca_session_id = ?, process_incarnation = ? WHERE id = ?"
      )
      .run(WORKER, process, id)
  runsIn(null)
  // Only handed a task: a person's own chat.
  expect(worker()).toBeNull()

  runsIn(structuredWorkerProcessIncarnation(WORKER))
  expect(worker()).toEqual(['ranger', true])

  // In another bot's home it is that bot's chat.
  sessionsOf.docs = [...sessionsOf.docs!, WORKER]
  expect(worker()).toBeNull()
  sessionsOf.docs = sessionsOf.docs.filter((one) => one !== WORKER)

  // Its agent starts again for its person, and never while it works for the bot.
  const wired = {
    readOnlySession: () => null,
    launchTools: { changed: async () => false, outdated: () => false }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `launchTools` reads only these parts.
  const [deps, wire] = [runtime.parts, () => wired] as unknown as [
    Parameters<typeof botChatHostDeps>[0],
    Parameters<typeof botChatHostDeps>[2]
  ]
  const { launchTools } = botChatHostDeps(deps, vi.fn(), wire)
  const startsAgain = async (chat = WORKER) =>
    launchTools.outdated(chat) && (await launchTools.changed(chat))
  noteChatStart(WORKER, true)
  noteChatStart(RANGER_THREAD, true)
  onTestFinished(() => [WORKER, RANGER_THREAD].forEach((chat) => noteChatStart(chat, false)))
  expect(await startsAgain()).toBe(false)
  // Nor while bots are off, when no bot is found for it.
  const enabled = vi.spyOn(runtime.parts.bots.records, 'enabled').mockReturnValue(false)
  expect(worker()).toBeNull()
  expect(await startsAgain()).toBe(false)
  enabled.mockRestore()
  // Nor once it is asked to stop, before it is known to have stopped.
  db.db
    .prepare('UPDATE dispatch_contexts SET capability_revoked_at = ? WHERE id = ?')
    .run('2027-01-01T00:00:00.000Z', id)
  expect(worker()).toEqual(['ranger', false])
  expect(await startsAgain()).toBe(false)

  db.dispatchCompletion.completeDispatch(id)
  expect(worker()).toEqual(['ranger', false])
  expect(await startsAgain()).toBe(true)
  expect(await startsAgain(RANGER_THREAD)).toBe(false)
  noteChatStart(WORKER, false)
  expect(await startsAgain()).toBe(false)
})
