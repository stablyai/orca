import { vi, type Mock } from 'vitest'
import { z } from 'zod'
import { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import type { OrchestrationCompatibilityEvidence } from '#shared/orchestration/orchestration-compatibility-evidence'
import type { RpcContext } from '../../core'
import { OWNER_MESSAGE_METHODS } from './owner-message-methods'

export const PANE_A = 'tab_a:11111111-1111-4111-8111-111111111111'
export const PANE_B = 'tab_b:22222222-2222-4222-8222-222222222222'

export function createOwnerQuestionHarness() {
  const db = new OrchestrationDb(':memory:')
  const liveHandles: Record<string, string> = { [PANE_A]: 'term_live_a', [PANE_B]: 'term_live_b' }
  const liveProcesses: Record<string, string> = { [PANE_A]: 'pty_a:inc_1', [PANE_B]: 'pty_b:inc_1' }
  const liveLaunches: Record<string, string> = { [PANE_A]: 'launch_a1', [PANE_B]: 'launch_b1' }
  const notifyMessageArrived: Mock = vi.fn()

  function context(caller: 'owner' | 'agent', evidence?: OrchestrationCompatibilityEvidence) {
    const runtime = {
      parts: {
        records: {
          getTerminalWorktreeIdForPaneKey: () => 'wt_1',
          getTerminalHandleForPaneKey: (paneKey: string) => liveHandles[paneKey] ?? null,
          getLiveTerminalPaneKey: (handle: string) =>
            Object.keys(liveHandles).find((paneKey) => liveHandles[paneKey] === handle) ?? null
        },
        agents: { getAgentStatusRowsForPane: () => [] },
        host: {
          requireStore: () => ({
            getSettings: () => ({ experimentalAppRail: true, experimentalActivityCenter: true })
          })
        },
        events: { notifyOwnerMessagesChanged: vi.fn() },
        mail: { notifyMessageArrived },
        orchestration: {
          recheckEndedProcessAskers: () => {},
          getOrchestrationDb: () => db,
          getExistingOrchestrationDb: () => db,
          verifyOrchestrationCompatibilityCaller: (proof?: OrchestrationCompatibilityEvidence) =>
            proof?.paneKey
              ? {
                  hostScope: { kind: 'local', hostId: 'local' },
                  paneKey: proof.paneKey,
                  terminalHandle: proof.terminalHandle ?? 'term_old',
                  processIncarnation: liveProcesses[proof.paneKey],
                  launchTokenHash: liveLaunches[proof.paneKey]
                }
              : null,
          orchestrationCallerVerifier: {
            confirmAgent: (
              paneKey: string,
              identity: { processIncarnation: string; launchTokenHash: string | null }
            ) =>
              liveProcesses[paneKey] === identity.processIncarnation &&
              liveLaunches[paneKey] === identity.launchTokenHash
                ? (liveHandles[paneKey] ?? null)
                : null
          }
        }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
    return {
      caller: caller === 'owner' ? { kind: 'desktop' } : { kind: 'local-cli' },
      orchestrationCompatibilityEvidence: evidence,
      runtime
    } as unknown as RpcContext
  }

  async function call(name: string, params: Record<string, unknown>, ctx: RpcContext) {
    const method = OWNER_MESSAGE_METHODS.find((entry) => entry.name === name)!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test names each method's own params.
    return await (method.handler as (params: Record<string, unknown>, ctx: RpcContext) => unknown)(
      params,
      ctx
    )
  }
  const attempt = (name: string, params: Record<string, unknown>, ctx: RpcContext) =>
    Promise.resolve().then(() => call(name, params, ctx))

  const asAgentIn = (paneKey: string) =>
    context('agent', { paneKey, terminalHandle: 'term_old', launchToken: 'secret' })

  const Result = z.object({
    message: z.object({
      id: z.string(),
      revision: z.number(),
      state: z.string(),
      answerText: z.string().nullable()
    })
  })
  const answer = async (id: string, text: string, ctx: RpcContext, revision = 1) =>
    Result.parse(await call('ownerMessages.owner.answer', { id, text, revision }, ctx)).message
  const ask = async (paneKey: string, title: string) =>
    Result.parse(await call('ownerMessages.add', { kind: 'question', title }, asAgentIn(paneKey)))
      .message
  const stored = (id: string) => db.ownerMessages.get(id)
  const answerMails = () =>
    db.db
      .prepare(
        "SELECT to_handle, subject, body, payload FROM messages WHERE from_handle = 'orca:questions' AND read = 0"
      )
      .all()
  const mailIdOf = (id: string): string | null => {
    const row = db.db
      .prepare('SELECT answer_mail_id AS mailId FROM owner_messages WHERE id = ?')
      .get(id)
    return z.object({ mailId: z.string().nullable() }).parse(row).mailId
  }

  return {
    db,
    liveLaunches,
    notifyMessageArrived,
    context,
    call,
    attempt,
    asAgentIn,
    answer,
    ask,
    stored,
    answerMails,
    mailIdOf
  }
}
