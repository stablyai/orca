import { describe, expect, it } from 'vitest'
import {
  nativeChatTranscriptPathOnExecutionHost,
  parseSshTranscriptPath,
  toSshTranscriptPath
} from './ssh-transcript-path'

describe('ssh-transcript-path', () => {
  it('returns null instead of throwing on malformed percent-encoding', () => {
    expect(parseSshTranscriptPath('orca-ssh-transcript:%E0%A4%A:/tmp/session.jsonl')).toBeNull()
    expect(parseSshTranscriptPath('orca-ssh-transcript:conn%2:/tmp/session.jsonl')).toBeNull()
    const encoded = toSshTranscriptPath('ssh:host/1', '/tmp/session.jsonl')
    expect(parseSshTranscriptPath(encoded)).toEqual({
      connectionId: 'ssh:host/1',
      remotePath: '/tmp/session.jsonl'
    })
  })

  it('rejects malformed client SSH transcript prefixes and falls back to SSH hook rows', () => {
    expect(
      nativeChatTranscriptPathOnExecutionHost(
        [],
        'session-1',
        'orca-ssh-transcript:%E0%A4%A:/tmp/session.jsonl'
      )
    ).toBeUndefined()

    expect(
      nativeChatTranscriptPathOnExecutionHost([], 'session-1', 'orca-ssh-transcript:no-separator')
    ).toBeUndefined()

    expect(
      nativeChatTranscriptPathOnExecutionHost(
        [
          {
            connectionId: 'ssh-conn-1',
            providerSession: {
              key: 'session_id',
              id: 'session-1',
              transcriptPath: '/remote/session.jsonl'
            }
          }
        ],
        'session-1',
        'orca-ssh-transcript:%E0%A4%A:/spoofed.jsonl'
      )
    ).toBe('orca-ssh-transcript:ssh-conn-1:/remote/session.jsonl')
  })
})
