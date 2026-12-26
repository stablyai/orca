import { describe, expect, it } from 'vitest'
import type { AiVaultAgent } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  nativePathsCoverSession,
  nativeSearchableCoverage
} from './session-scanner-orca-journal-coverage'

const FILE_TIME = { mtimeMs: 1_700_000_000_000, modifiedAt: '2023-11-14T22:13:20.000Z' }

describe('nativeSearchableCoverage', () => {
  it('indexes regular transcript files whose parent directory contains #', () => {
    const { indexByAgent } = nativeSearchableCoverage(
      [
        {
          agent: 'codex',
          rootDir: '/Users/alice/work#2/.codex/sessions',
          files: [
            {
              path: '/Users/alice/work#2/.codex/sessions/2026/05/rollout-2026-05-01-ses_123.jsonl',
              ...FILE_TIME
            }
          ]
        }
      ],
      100
    )

    expect(nativePathsCoverSession(indexByAgent.get('codex'), 'ses_123')).toBe(true)
  })

  it('indexes streamed transcript files whose parent directory or filename contains #', () => {
    const streamed = new Map<AiVaultAgent, readonly string[]>([
      [
        'claude',
        [
          '/Users/alice/C#/.claude/projects/ws/session-abc.jsonl',
          '/Users/alice/.claude/projects/ws/chat#1-session-def.jsonl',
          '/tmp/opencode.db#backup/session-ghi.jsonl'
        ]
      ]
    ])
    const { indexByAgent } = nativeSearchableCoverage([], Number.POSITIVE_INFINITY, streamed)

    expect(nativePathsCoverSession(indexByAgent.get('claude'), 'session-abc')).toBe(true)
    expect(nativePathsCoverSession(indexByAgent.get('claude'), 'session-def')).toBe(true)
    expect(nativePathsCoverSession(indexByAgent.get('claude'), 'session-ghi')).toBe(true)
  })

  it('keeps exact hash-id matching for synthetic SQLite session paths', () => {
    const { indexByAgent } = nativeSearchableCoverage(
      [
        {
          agent: 'opencode',
          rootDir: '/Users/alice/work#2/.local/share/opencode',
          files: [
            {
              path: '/Users/alice/work#2/.local/share/opencode/opencode.db#ses_789',
              ...FILE_TIME
            }
          ]
        }
      ],
      100
    )

    expect(nativePathsCoverSession(indexByAgent.get('opencode'), 'ses_789')).toBe(true)
    expect(nativePathsCoverSession(indexByAgent.get('opencode'), 'ses_7')).toBe(false)
  })
})
