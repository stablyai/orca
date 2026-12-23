import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { mobileNativeChatTurnSummaries } from './mobile-native-chat-turn-summary'

function assistant(id: string, blocks: NativeChatMessage['blocks']): NativeChatMessage {
  return { id, role: 'assistant', blocks, timestamp: 1_000, source: 'transcript' }
}

describe('mobileNativeChatTurnSummaries', () => {
  it('excludes unlanded edits from fileChange counts while keeping landed edits and stateless succeeded edit tools', () => {
    const failedOnly = [
      assistant('a1', [
        {
          type: 'tool-call',
          name: 'Edit',
          callId: 'e1',
          input: { file_path: 'src/app.ts', old_string: 'a', new_string: 'b' },
          state: 'failed'
        },
        { type: 'tool-result', callId: 'e1', output: 'old_string not found', isError: true }
      ])
    ]
    expect(mobileNativeChatTurnSummaries(failedOnly, ['t1']).get('t1')).toEqual({
      clauses: [],
      failed: 1,
      workers: 0
    })

    // Legacy transcript without explicit call.state still drops failed edits via result.isError.
    const statelessFailedAndCommand = [
      assistant('a2', [
        {
          type: 'tool-call',
          name: 'Edit',
          callId: 'e2',
          input: { file_path: 'src/a.ts', old_string: 'x', new_string: 'y' }
        },
        { type: 'tool-result', callId: 'e2', output: 'failed', isError: true },
        { type: 'tool-call', name: 'Bash', callId: 'b1', input: { command: 'pnpm test' } },
        { type: 'tool-result', callId: 'b1', output: 'ok', isError: false }
      ])
    ]
    expect(mobileNativeChatTurnSummaries(statelessFailedAndCommand, ['t2']).get('t2')).toEqual({
      clauses: [{ category: 'unknown', count: 1 }],
      failed: 1,
      workers: 0
    })

    // A landed edit still counts only the landed file alongside a failed edit.
    const mixedEdits = [
      assistant('a3', [
        {
          type: 'tool-call',
          name: 'Edit',
          callId: 'e3',
          input: { file_path: 'src/a.ts', old_string: 'x', new_string: 'y' },
          state: 'completed'
        },
        { type: 'tool-result', callId: 'e3', output: 'ok', isError: false },
        {
          type: 'tool-call',
          name: 'Edit',
          callId: 'e4',
          input: { file_path: 'src/b.ts', old_string: 'm', new_string: 'n' },
          state: 'failed'
        },
        { type: 'tool-result', callId: 'e4', output: 'failed', isError: true }
      ])
    ]
    expect(mobileNativeChatTurnSummaries(mixedEdits, ['t3']).get('t3')).toEqual({
      clauses: [{ category: 'fileChange', count: 1 }],
      failed: 1,
      workers: 0
    })

    // A legacy non-diff-card edit tool without explicit call.state still counts as edited.
    const statelessWrite = [
      assistant('a4', [
        {
          type: 'tool-call',
          name: 'write_to_file',
          callId: 'w1',
          input: { TargetFile: 'src/new.ts', CodeContent: 'export {}' }
        },
        { type: 'tool-result', callId: 'w1', output: 'wrote file', isError: false }
      ])
    ]
    expect(mobileNativeChatTurnSummaries(statelessWrite, ['t4']).get('t4')).toEqual({
      clauses: [{ category: 'fileChange', count: 1 }],
      failed: 0,
      workers: 0
    })

    // An unanswered stateless edit call has not landed and must not count as edited.
    const unansweredStateless = [
      assistant('a5', [
        {
          type: 'tool-call',
          name: 'Edit',
          callId: 'e5',
          input: { file_path: 'src/pending.ts', old_string: 'a', new_string: 'b' }
        }
      ])
    ]
    expect(mobileNativeChatTurnSummaries(unansweredStateless, ['t5']).get('t5')).toEqual({
      clauses: [],
      failed: 0,
      workers: 0
    })

    // A shell command running apply_patch (category 'unknown') must not turn a failed Edit into 1 file edited.
    const failedEditPlusShellPatch = [
      assistant('a6', [
        {
          type: 'tool-call',
          name: 'Edit',
          callId: 'e6',
          input: { file_path: 'src/a.ts', old_string: 'x', new_string: 'y' },
          state: 'failed'
        },
        { type: 'tool-result', callId: 'e6', output: 'failed', isError: true },
        {
          type: 'tool-call',
          name: 'exec_command',
          callId: 'sh1',
          input: {
            cmd: "apply_patch <<'EOF'\n*** Begin Patch\n*** Add File: src/b.ts\n+export {}\n*** End Patch\nEOF"
          },
          state: 'completed'
        },
        {
          type: 'tool-result',
          callId: 'sh1',
          output: 'Success. Updated the following files:\nA src/b.ts\n',
          isError: false
        }
      ])
    ]
    expect(mobileNativeChatTurnSummaries(failedEditPlusShellPatch, ['t6']).get('t6')).toEqual({
      clauses: [{ category: 'unknown', count: 1 }],
      failed: 1,
      workers: 0
    })
  })
})
