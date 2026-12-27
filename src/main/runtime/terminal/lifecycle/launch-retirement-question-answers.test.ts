import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { questionAnswerMailId } from '../../orchestration/db/owner-messages/owner-answer-withdrawal'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { withDurableRuntimeStore } from '../../construction/test-context/runtime-durable-store-fixture'
import type { RpcContext } from '../../rpc/core'
import { ORCHESTRATION_CHECK_METHODS } from '../../rpc/methods/orchestration/messaging/check-methods'
import { registerBoundPty } from '../layout/bind-first-pane.test-fixture'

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
    runtime.setOrchestrationDb(db)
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
        launchTokenHash: createHash('sha256').update(TOKEN).digest('hex')
      },
      { kind: 'question', title: 'Merge now?', body: '' }
    )
    db.ownerQuestionAnswers.answer(question.id, 'Wait', 1)
    db.messages.insertMessage({
      id: questionAnswerMailId(question.id),
      from: 'orca:questions',
      to: 'term_c',
      type: 'status',
      subject: 'Answer: Merge now?',
      orcaAuthored: 'question-answer'
    })
    return question
  }

  it('is taken back, and its question reopened, when the asking launch ends with its terminal', async () => {
    const question = answerAskedByThisLaunch()

    await runtime.onPtyExit('pty-c', 0)

    expect(db.inbox.getUnreadMessages('term_c')).toEqual([])
    expect(db.ownerMessages.get(question.id)).toMatchObject({ state: 'open', answerText: null })
  })

  it('is still taken back before the next read when the first withdrawal fails', async () => {
    const question = answerAskedByThisLaunch()
    vi.spyOn(db.ownerQuestionAnswers, 'withdrawLaunch').mockImplementationOnce(() => {
      throw new Error('database is locked')
    })
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    await runtime.onPtyExit('pty-c', 0)
    const check = ORCHESTRATION_CHECK_METHODS[0]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a terminal's check reads only the runtime from its context.
    const context = { runtime } as unknown as RpcContext
    const read = await check.handler(check.params.parse({ terminal: 'term_c', all: true }), context)

    expect(read).toMatchObject({ count: 0 })
    expect(db.ownerMessages.get(question.id)).toMatchObject({ state: 'open', answerText: null })
  })
})
