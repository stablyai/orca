import { expect, it } from 'vitest'
import { toCodexAppServerResponseError } from '../../app-server/codex-app-server-request-error'
import { CodexAppliedSettings } from '../catalog/codex-structured-applied-settings'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { compactCodexStructuredSession } from './codex-structured-prompt-ownership'
import type { StructuredAgentSessionCommandRun } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'

function compactingSession(settingsRefusal?: { code: number; message: string }) {
  const requests: [string, unknown][] = []
  const appliedSettings = new CodexAppliedSettings()
  appliedSettings.observe({ model: 'gpt-old', effort: 'medium' })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: compaction reads only these fields.
  const session = {
    threadId: 'thread-1',
    fence: 1,
    acquisitionGeneration: 'generation-1',
    ended: false,
    appliedSettings,
    translator: null,
    connection: {
      closed: false,
      request: async (method: string, params: Record<string, unknown>) => {
        requests.push([method, params])
        if (method !== 'thread/settings/update') {
          return {}
        }
        if (settingsRefusal) {
          throw toCodexAppServerResponseError(method, settingsRefusal)
        }
        // No thread/settings/updated echo: the reply alone must let compaction go ahead.
        return {}
      }
    }
  } as unknown as CodexSession
  return { session, requests }
}

const compact = (session: CodexSession, model: string, effort: string) =>
  compactCodexStructuredSession(
    new Map([['session-1', session]]),
    {
      sessionId: 'session-1',
      fence: 1,
      executionOptions: { model, effort },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a session without a translator never reads the command.
      command: { clientMessageId: 'compact-1' } as StructuredAgentSessionCommandRun
    },
    undefined
  )

it('applies a picked model before compacting without waiting for a settings echo, and refuses when Codex rejects the model', async () => {
  const switched = compactingSession()
  await expect(compact(switched.session, 'gpt-new', 'xhigh')).resolves.toMatchObject({
    state: 'accepted'
  })
  expect(switched.requests).toEqual([
    ['thread/settings/update', { threadId: 'thread-1', model: 'gpt-new', effort: 'xhigh' }],
    ['thread/compact/start', { threadId: 'thread-1' }]
  ])

  const unchanged = compactingSession()
  await compact(unchanged.session, 'gpt-old', 'medium')
  expect(unchanged.requests.map(([method]) => method)).toEqual(['thread/compact/start'])

  const refused = compactingSession({ code: -32600, message: 'unknown model' })
  await expect(compact(refused.session, 'gpt-new', 'xhigh')).resolves.toMatchObject({
    state: 'rejected',
    rejection: { detail: { text: 'unknown model' } }
  })
  expect(refused.requests.map(([method]) => method)).toEqual(['thread/settings/update'])
})

it('compacts as before on a Codex without thread/settings/update, but refuses an effort it lacks', async () => {
  const old = compactingSession({
    code: -32600,
    message:
      'Invalid request: unknown variant `thread/settings/update`, expected one of `initialize`, `thread/start`'
  })
  await expect(compact(old.session, 'gpt-new', 'xhigh')).resolves.toMatchObject({
    state: 'accepted'
  })
  await expect(compact(old.session, 'gpt-newer', 'high')).resolves.toMatchObject({
    state: 'accepted'
  })
  expect(old.requests.map(([method]) => method)).toEqual([
    'thread/settings/update',
    'thread/compact/start',
    'thread/compact/start'
  ])

  const badEffort = compactingSession({
    code: -32600,
    message: 'Invalid request: unknown variant `ultra`, expected one of `low`, `medium`, `high`'
  })
  await expect(compact(badEffort.session, 'gpt-new', 'ultra')).resolves.toMatchObject({
    state: 'rejected'
  })
  expect(badEffort.requests.map(([method]) => method)).toEqual(['thread/settings/update'])
})
