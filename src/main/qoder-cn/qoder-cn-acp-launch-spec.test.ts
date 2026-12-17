import { describe, expect, it } from 'vitest'
import {
  parseResumeInvocations,
  resumesOwnedSession
} from '../ai-vault/structured-sessions/history-row-ownership-lookup'
import type { StructuredProviderSessionOwnership } from '../native-chat/agent-session-wire/host/structured-provider-session-ownership'

describe('QODER_CN_LAUNCH_SPEC', () => {
  it('guards terminal resume invocations for owned qoder-cn sessions', () => {
    const owned: StructuredProviderSessionOwnership = {
      sessionId: 'chat-1',
      workspaceId: 'wt-1',
      provider: 'qoder-cn',
      providerSessionId: 'sess-1',
      wslDistro: null,
      leaseNeverAcquired: false,
      ownerObservation: {
        claimStatus: 'released',
        handoffStage: null,
        handoffOperationId: null,
        ownerProcess: null,
        reservedSpawnToken: null,
        provenHandleLinkId: null,
        leaseDeadlineAt: 0,
        lastRenewedAt: 0,
        deathEvidence: null,
        unreconciled: false
      },
      role: 'head',
      key: {
        family: 'qoder-cn',
        id: 'sess-1',
        home: { variable: 'QODERCN_CONFIG_DIR', path: '/home/u/.qoder-cn' }
      }
    }

    const targeted = parseResumeInvocations('qoderclicn --resume sess-1')
    expect(targeted).toHaveLength(1)
    expect(targeted[0]).toMatchObject({ provider: 'qoder-cn', target: 'sess-1' })
    expect(resumesOwnedSession(targeted[0]!, owned)).toBe(true)

    const other = parseResumeInvocations('qoderclicn -r sess-2')
    expect(other).toHaveLength(1)
    expect(resumesOwnedSession(other[0]!, owned)).toBe(false)

    const targetless = parseResumeInvocations('qoderclicn --continue')
    expect(targetless).toHaveLength(1)
    expect(targetless[0]).toMatchObject({ provider: 'qoder-cn', target: null })
    expect(resumesOwnedSession(targetless[0]!, owned)).toBe(true)

    expect(parseResumeInvocations('qoderclicn --acp')).toEqual([])
  })
})
