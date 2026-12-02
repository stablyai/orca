import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionRewindFork } from '../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import { applyAgentSessionStoreMutation } from '../../../runtime/agent-session/records/agent-session-store-mutation'
import type { AgentSessionStoreState } from '../../../runtime/agent-session/records/agent-session-store-state'
import { piResumeFiles } from './pi-resume-files'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'pi-resume-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

function chat(source: string, fork?: Omit<AgentSessionRewindFork, 'sourceSessionId'>) {
  const record: Pick<AgentSessionRecord, 'providerHandleChain' | 'rewind'> = {
    providerHandleChain: [
      {
        linkId: 'link-1',
        handle: { transport: 'jsonl-rpc', agent: 'pi', nativeId: source },
        origin: 'resumed',
        mintedAtFence: 1,
        observedAt: 1
      }
    ],
    ...(fork
      ? {
          rewind: {
            operationId: 'op',
            callerKey: 'caller',
            itemId: 'item',
            expectedEpoch: 'epoch',
            phase: 'prepared',
            providerFork: { ...fork, sourceSessionId: source }
          }
        }
      : {})
  }
  return record
}

describe('Pi resume files', () => {
  it('resumes the saved file of a chat without a rewind', async () => {
    const source = join(dir, 'source.jsonl')
    await writeFile(source, `${JSON.stringify({ type: 'session', cwd: dir, id: 'source' })}\n`)
    await expect(piResumeFiles(chat(source), dir)).resolves.toEqual({ sessionFile: source })
  })

  it('replaces a resumed chat whose file is gone', async () => {
    await expect(piResumeFiles(chat(join(dir, 'source.jsonl')), dir)).resolves.toEqual({
      replacement: 'restore-failed'
    })
  })

  it('starts a fork that kept no answer at its path, since Pi saves it with its next answer', async () => {
    const source = join(dir, 'source.jsonl')
    const fork = join(dir, 'fork.jsonl')
    await expect(
      piResumeFiles(
        chat(source, { sessionId: fork, replacesSessionId: source, materialized: true }),
        dir
      )
    ).resolves.toEqual({ sessionFile: fork })
  })

  it('replaces a fork that kept no answer once a prompt was sent to it and its file is gone', async () => {
    const source = join(dir, 'source.jsonl')
    const fork = join(dir, 'fork.jsonl')
    const record = chat(source, { sessionId: fork, replacesSessionId: source, materialized: true })
    // The rewind made the fork the chat's head; the next send commits a prompt Pi may answer.
    const head = record.providerHandleChain[0]!
    const forked = {
      ...record,
      sessionId: 'chat',
      providerHandleChain: [
        head,
        {
          ...head,
          linkId: 'link-2',
          handle: { ...head.handle, nativeId: fork },
          origin: 'forked' as const,
          forkedFromKey: 'source-key'
        }
      ]
    } as AgentSessionRecord
    const state = { records: new Map([['chat', forked]]) } as AgentSessionStoreState
    applyAgentSessionStoreMutation(state, { kind: 'submission-wake', sessionId: 'chat' }, 2)
    await expect(piResumeFiles(state.records.get('chat')!, dir)).resolves.toEqual({
      replacement: 'restore-failed'
    })
  })

  it('replaces a fork that kept history once its file is gone', async () => {
    const source = join(dir, 'source.jsonl')
    const fork = join(dir, 'fork.jsonl')
    await expect(
      piResumeFiles(
        chat(source, {
          sessionId: fork,
          throughEntryId: 'a1',
          replacesSessionId: source,
          materialized: true
        }),
        dir
      )
    ).resolves.toEqual({ replacement: 'restore-failed' })
  })
})
