import { expect, it, vi } from 'vitest'
import type { RpcContext } from '../../../core'
import { createWithLaunchClaudeAccount } from '../../../../orchestration/db/launch-accounts/launch-claude-account-lookup'
import { handleStructuredAgentSessionCreate } from './structured-agent-session-create-handler'
import { ensureStructuredHostInstalled } from './structured-agent-session-gate'
import type * as Gate from './structured-agent-session-gate'

vi.mock('./structured-agent-session-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof Gate>()),
  requireStructuredAgentAudience: vi.fn(),
  // The host holds no chat yet.
  ensureStructuredHostInstalled: vi.fn(async () => {})
}))

type CreateParams = Parameters<typeof handleStructuredAgentSessionCreate>[0]

it('refuses a create of an id an --account launch is still creating, while no chat exists', async () => {
  let finish = (): void => {}
  const recorded: string[] = []
  const launch = createWithLaunchClaudeAccount({
    db: {
      launchClaudeAccounts: {
        getLaunchClaudeAccount: () => null,
        recordLaunchClaudeAccount: (sessionId, accountId) =>
          recorded.push(`${sessionId}=${accountId}`),
        deleteLaunchClaudeAccount: () => {}
      }
    },
    sessionId: 'session-1',
    accountId: 'work',
    ensureHost: async () => {},
    exists: () => false,
    create: async (assertBound) => {
      assertBound()
      await new Promise<void>((done) => {
        finish = done
      })
      return { ok: true }
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the refusal comes before the handler reads the context; the host install is mocked.
  const ctx = {
    caller: { kind: 'desktop' },
    runtime: { getExistingOrchestrationDbForReceipts: () => null }
  } as unknown as RpcContext
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a worktree create's fields; the refusal reads only the envelope.
  const params = {
    envelope: {
      sessionId: 'session-1',
      clientOperationId: 'operation-1',
      expectedRuntimeFence: null,
      payloadFingerprint: ''
    },
    worktree: 'id:worktree-1',
    agent: 'claude'
  } as unknown as CreateParams
  await expect(handleStructuredAgentSessionCreate(params, ctx)).resolves.toEqual({
    ok: false,
    refusal: expect.objectContaining({ code: 'agent_session_conflict' })
  })
  finish()
  await expect(launch).resolves.toEqual({ ok: true })
  expect(recorded).toEqual(['session-1=work'])
})

it('clears a binding a crash left for the id of a new Claude chat before creating it', async () => {
  const deleted: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the binding step reads only the store; the create after it is not under test.
  const ctx = {
    caller: { kind: 'desktop' },
    runtime: {
      getExistingOrchestrationDbForReceipts: () => ({
        launchClaudeAccounts: {
          getLaunchClaudeAccount: () => 'work',
          recordLaunchClaudeAccount: () => {},
          deleteLaunchClaudeAccount: (sessionId: string) => deleted.push(sessionId)
        }
      })
    }
  } as unknown as RpcContext
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a worktree create's fields; the binding step reads only the envelope.
  const params = {
    envelope: {
      sessionId: 'session-2',
      clientOperationId: 'operation-2',
      expectedRuntimeFence: null,
      payloadFingerprint: ''
    },
    worktree: 'id:worktree-1',
    agent: 'claude'
  } as unknown as CreateParams
  // The create itself fails on the stub runtime; the binding was cleared before it ran.
  await handleStructuredAgentSessionCreate(params, ctx).catch(() => undefined)
  expect(deleted).toEqual(['session-2'])
})

// A throw would read as a lost answer, and the client could not tell that no chat was made.
it('refuses a create whose host cannot install as not started, instead of throwing', async () => {
  vi.mocked(ensureStructuredHostInstalled).mockRejectedValue(new Error('the journal cannot open'))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host fails to install before the handler reads more of the context.
  const ctx = {
    caller: { kind: 'desktop' },
    runtime: { getExistingOrchestrationDbForReceipts: () => null }
  } as unknown as RpcContext
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a worktree create's fields; the refusal reads only the envelope.
  const params = {
    envelope: {
      sessionId: 'session-3',
      clientOperationId: 'operation-3',
      expectedRuntimeFence: null,
      payloadFingerprint: ''
    },
    worktree: 'id:worktree-1',
    agent: 'claude'
  } as unknown as CreateParams
  let release = (): void => {}
  const launch = createWithLaunchClaudeAccount({
    db: null,
    sessionId: 'session-3',
    accountId: 'work',
    ensureHost: async () => {},
    exists: () => false,
    create: () =>
      new Promise<{ ok: boolean }>((done) => {
        release = () => done({ ok: false })
      })
  })
  const refused = {
    ok: false,
    refusal: expect.objectContaining({ code: 'structured_agent_session_unsupported' })
  }
  await expect(handleStructuredAgentSessionCreate(params, ctx)).resolves.toEqual(refused)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a fork installs the host before it reads its source.
  const fork = {
    ...params,
    envelope: { ...params.envelope, sessionId: 'session-4' },
    forkFrom: {}
  } as unknown as CreateParams
  await expect(handleStructuredAgentSessionCreate(fork, ctx)).resolves.toEqual(refused)
  release()
  await launch
})
