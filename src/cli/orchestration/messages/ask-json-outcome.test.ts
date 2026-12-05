import { afterEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_ASK_RETURNS_AT_ONCE_RUNTIME_CAPABILITY } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import { RuntimeClient } from '../../runtime/client'
import { ORCHESTRATION_QUESTION_HANDLER } from './question-handler'

const wait = {
  messageId: 'q_42',
  threadId: 'q_42',
  answer: null,
  timedOut: false,
  cancelled: false,
  connectionLost: false
}

const outcomes = [
  {
    name: 'newly pending question',
    result: { ...wait, pending: true },
    outcome: 'pending',
    pending: true,
    exit: 0
  },
  {
    name: 'timeout on a known question',
    result: { ...wait, timedOut: true },
    outcome: 'timed_out_pending',
    pending: true,
    exit: 1
  },
  {
    name: 'timeout without an identity',
    result: { ...wait, messageId: null, timedOut: true },
    outcome: 'timed_out',
    pending: undefined,
    exit: 1
  },
  {
    name: 'timeout after the question stopped being pending',
    result: { ...wait, timedOut: true, pending: false },
    outcome: 'timed_out',
    pending: false,
    exit: 1
  },
  {
    name: 'disconnection with unknown question state',
    result: { ...wait, cancelled: true, connectionLost: true },
    outcome: 'connection_lost',
    pending: undefined,
    exit: 1
  },
  {
    name: 'cancelled wait',
    result: { ...wait, cancelled: true },
    outcome: 'cancelled',
    pending: undefined,
    exit: 1
  },
  {
    name: 'empty but committed answer',
    result: { ...wait, answer: '' },
    outcome: 'answered',
    pending: false,
    exit: 0
  },
  {
    name: 'unanswered notice',
    result: { ...wait, told: 'unanswered', notice: 'unanswered' },
    outcome: 'unanswered',
    pending: undefined,
    exit: 0
  },
  {
    name: 'dropped notice',
    result: { ...wait, told: 'dropped', notice: 'dropped' },
    outcome: 'dropped',
    pending: undefined,
    exit: 0
  },
  {
    name: 'Windows resume',
    result: {
      ...wait,
      legacyCompatibility: {
        resumeRequired: true,
        resumeCommand: 'orca orchestration ask --resume q_42'
      }
    },
    outcome: 'resume_required',
    pending: undefined,
    exit: 75
  },
  {
    name: 'accepted receipt without a final wait state',
    result: { ...wait, accepted: true },
    outcome: 'unknown',
    pending: undefined,
    exit: 0
  }
]

describe('orchestration ask JSON result', () => {
  const originalExitCode = process.exitCode
  afterEach(() => {
    process.exitCode = originalExitCode
    vi.restoreAllMocks()
  })

  it.each(outcomes)(
    'classifies $name in concise and full JSON',
    async ({ result, outcome, pending, exit }) => {
      const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
      vi.spyOn(client, 'call').mockImplementation(async (method: string) => ({
        id: 'ask',
        ok: true,
        result:
          method === 'status.get'
            ? { capabilities: [ORCHESTRATION_ASK_RETURNS_AT_ONCE_RUNTIME_CAPABILITY] }
            : result,
        _meta: { runtimeId: 'runtime' }
      }))
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      const diagnostic = vi.spyOn(console, 'error').mockImplementation(() => {})
      for (const full of [false, true]) {
        process.exitCode = 0
        const flags = new Map<string, string | boolean>([
          ['from', 'term_worker'],
          outcome === 'pending' || outcome === 'resume_required'
            ? ['question', 'Which task?']
            : ['resume', 'q_42']
        ])
        if (full) {
          flags.set('full', true)
        }
        await ORCHESTRATION_QUESTION_HANDLER['orchestration ask']({
          flags,
          client,
          cwd: '/tmp',
          json: true
        })
        const envelope = JSON.parse(String(log.mock.calls.at(-1)?.[0]))
        expect(envelope.result.outcome).toBe(outcome)
        expect(envelope.result.pending).toBe(pending)
        expect(envelope.result.messageId).toBe(result.messageId)
        expect(process.exitCode).toBe(exit)
        if (outcome === 'timed_out') {
          expect(envelope.result.next).toBeUndefined()
          expect(diagnostic.mock.calls.flat().join(' ')).not.toContain('--resume')
        }
        if (outcome === 'timed_out_pending' && !full) {
          expect(envelope.result.next).toContain('--resume q_42')
        }
        if (full) {
          expect(envelope.result).toMatchObject(result)
        }
      }
    }
  )
})
