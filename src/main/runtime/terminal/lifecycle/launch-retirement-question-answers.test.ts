import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { questionAnswerMailId } from '../../orchestration/db/owner-messages/owner-answer-withdrawal'
import { questionAnswerNotice } from '../../orchestration/db/owner-messages/owner-answer-reveal'
import type { OrchestrationCompatibilityEvidence } from '#shared/orchestration/orchestration-compatibility-evidence'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { withDurableRuntimeStore } from '../../construction/test-context/runtime-durable-store-fixture'
import type { RpcContext } from '../../rpc/core'
import { ORCHESTRATION_CHECK_METHODS } from '../../rpc/methods/orchestration/messaging/check-methods'
import { registerBoundPty } from '../layout/bind-first-pane.test-fixture'
import { RpcDispatcher } from '../../rpc/dispatcher'
import { ORCHESTRATION_METHODS } from '../../rpc/methods/orchestration/orchestration'
import { ORCHESTRATION_CONTRACT_VERSION } from '#shared/orchestration/orchestration-runtime-capabilities'

const LEAF = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const PANE = `tab_c:${LEAF}`
const TOKEN = 'launch-token-of-the-asking-agent'

describe('an owner answer its asking agent never read', () => {
  let db: OrchestrationDb
  let runtime: OrcaRuntimeService

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    let session = getDefaultWorkspaceSession()
    const store = withDurableRuntimeStore({
      getWorkspaceSession: () => session,
      parts: {
        sessionSnapshots: {
          setWorkspaceSession: (next: WorkspaceSessionState) => {
            session = next
          }
        }
      },
      getSettings: () => ({})
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake carries every store method a terminal exit reaches.
    runtime = new OrcaRuntimeService(store as never)
    runtime.parts.crew.setOrchestrationDb(db)
    registerBoundPty(runtime, 'pty-c', 'wt', null, {
      tabId: 'tab_c',
      leafId: LEAF,
      terminalHandle: 'term_c',
      incarnationId: 'inc_1',
      agentLaunchAuthority: { launchToken: TOKEN, launchAgent: 'claude' }
    })
  })
  afterEach(() => db.close())

  function answerAskedByThisLaunch() {
    const question = db.ownerMessages.add(
      {
        worktreeId: 'wt',
        paneKey: PANE,
        orcaSessionId: null,
        processIncarnation: 'pty-c:inc_1',
        launchTokenHash: createHash('sha256').update(TOKEN).digest('hex'),
        process: null,
        askerHost: 'local'
      },
      { kind: 'question', title: 'Merge now?', body: '', agent: null, model: null },
      20
    )!
    const mailId = questionAnswerMailId(question.id)
    db.ownerQuestionAnswers.answer(question.id, 'Wait', 1, mailId)
    db.messages.insertMessage({
      id: mailId,
      from: 'orca:questions',
      to: 'term_c',
      type: 'status',
      subject: 'Answer: Merge now?',
      body: questionAnswerNotice(question.id),
      orcaAuthored: 'question-answer'
    })
    return question
  }

  it('is taken back, and its question reopened, when the asking launch ends with its terminal', async () => {
    const question = answerAskedByThisLaunch()

    await runtime.parts.exits.onPtyExit('pty-c', 0)

    expect(db.inbox.getUnreadMessages('term_c')).toEqual([])
    expect(db.ownerMessages.get(question.id)).toMatchObject({ state: 'open', answerText: null })
  })

  it('is still taken back before the next read when the first withdrawal fails', async () => {
    const question = answerAskedByThisLaunch()
    vi.spyOn(db.ownerQuestionAnswers, 'withdrawLaunch').mockImplementationOnce(() => {
      throw new Error('database is locked')
    })
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    await runtime.parts.exits.onPtyExit('pty-c', 0)
    const check = ORCHESTRATION_CHECK_METHODS[0]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a terminal's check reads only the runtime from its context.
    const context = { runtime } as unknown as RpcContext
    const read = await check.handler(
      check.params.parse({ terminal: 'term_c', peek: true }),
      context
    )

    expect(read).toMatchObject({ count: 0 })
    expect(db.ownerMessages.get(question.id)).toMatchObject({ state: 'open', answerText: null })
  })

  // Anyone holding the terminal's handle can run a check on its mailbox: a shell in the pane, a script,
  // another agent. Only the launch that asked reads the answer.
  it('shows the answer to the asking launch alone, never to another reader of its mailbox', async () => {
    const question = answerAskedByThisLaunch()
    const check = ORCHESTRATION_CHECK_METHODS[0]
    const read = async (
      evidence?: OrchestrationCompatibilityEvidence,
      modes: Record<string, boolean>[] = [{ peek: true }, { all: true }]
    ) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a check reads only these context fields.
      const context = {
        runtime,
        orchestrationCompatibilityEvidence: evidence
      } as unknown as RpcContext
      const results = []
      for (const mode of modes) {
        const params = check.params.parse({ terminal: 'term_c', ...mode })
        const receipt = await check.handler(params, context)
        // What the check's durable receipt keeps, and a replay returns, never holds the answer.
        expect(JSON.stringify(receipt)).not.toContain('Wait')
        results.push(await check.presentReply!(receipt, params, context))
      }
      return JSON.stringify(results)
    }
    const notice = JSON.stringify(questionAnswerNotice(question.id)).slice(1, -1)

    for (const stranger of [
      undefined,
      { paneKey: PANE, terminalHandle: 'term_c', launchToken: 'guessed' }
    ]) {
      const seen = await read(stranger)
      expect(seen).toContain(notice)
      expect(seen).not.toContain('Wait')
    }
    const asker = { paneKey: PANE, terminalHandle: 'term_c', launchToken: TOKEN }
    // Only a consuming check keeps a durable receipt; it takes the mail, so it reads last.
    for (const seen of [await read(asker), await read(asker, [{}])]) {
      expect(seen).toContain('Wait')
      expect(seen).not.toContain(notice)
    }
  })

  it('replays a consuming check to another process without the answer its asker read', async () => {
    const question = answerAskedByThisLaunch()
    const dispatcher = new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS })
    const check = (launchToken: string, callerProcessId: number) =>
      dispatcher.dispatch({
        id: 'check',
        authToken: 'test',
        method: 'orchestration.check',
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
        orchestrationRequestId: 'consuming-check',
        orchestrationCompatibilityEvidence: {
          paneKey: PANE,
          terminalHandle: 'term_c',
          launchToken
        },
        params: { terminal: 'term_c', callerProcessId }
      })

    expect(JSON.stringify(await check(TOKEN, 101))).toContain('Wait')
    const replay = await check('guessed', 202)

    expect(replay).toMatchObject({ ok: true, result: { mutation: { replayed: true } } })
    expect(JSON.stringify(replay)).not.toContain('Wait')
    expect(JSON.stringify(replay)).toContain(
      JSON.stringify(questionAnswerNotice(question.id)).slice(1, -1)
    )
  })
})
