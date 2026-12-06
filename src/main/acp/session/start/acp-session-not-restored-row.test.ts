import { describe, expect, it } from 'vitest'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentSessionProviderHandleLink } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../antigravity/antigravity-acp-launch-spec'
import {
  acpIsRestoreFailedReason,
  acpSessionNotRestoredItem,
  acpSessionNotRestoredRow,
  resolveAcpLaunchResume
} from './acp-session-reopen-failure'

function rowBody(reason: string) {
  const [row] = acpSessionNotRestoredRow('lost-key', 'provider-session', 'Antigravity', reason)
  if (row?.type !== 'item.update') {
    throw new Error('expected one loss row')
  }
  return row
}

describe('acpSessionNotRestoredRow', () => {
  it.each([
    ['restore-failed', 'sessionNotRestored'],
    ['restore-failed-catch-up', 'sessionRestoredWithHistory'],
    ['mcp-servers-changed', 'sessionReplacedForMcpServers'],
    ['backend-changed', 'sessionBackendChanged'],
    ['poisoned', 'sessionBackendChanged']
  ] as const)('reports a %s replacement as %s', (reason, kind) => {
    const row = rowBody(reason)
    const words = agentSessionFailureWords(agentSessionFailureFact(kind), {
      surface: 'row',
      agentName: 'Antigravity'
    })
    expect(row).toMatchObject({
      item: acpSessionNotRestoredItem('lost-key'),
      lossWarning: true,
      body: { kind: 'status', tone: 'warning', text: words.text, failure: { kind } },
      join: { thread: 'provider-session' }
    })
  })

  it('never says a deliberate MCP replacement failed to reopen', () => {
    const { body } = rowBody('mcp-servers-changed')
    expect(body.kind === 'status' && body.text).not.toContain("couldn't reopen")
  })

  it('still re-emits missed rows for an MCP replacement', () => {
    expect(acpIsRestoreFailedReason('mcp-servers-changed')).toBe(true)
    expect(acpIsRestoreFailedReason('restore-failed-catch-up')).toBe(true)
  })
})

describe('resolveAcpLaunchResume loss keys', () => {
  function link(index: number, reason?: string): AgentSessionProviderHandleLink {
    return {
      linkId: `link-${index}`,
      handle: { transport: 'acp', agent: 'antigravity', nativeId: `session-${index}` },
      origin: index === 0 ? 'adopted' : 'created',
      mintedAtFence: 1,
      observedAt: index,
      ...(reason ? { replaces: { key: `lost-${index}`, reason, replacedAt: index } } : {})
    }
  }

  it('owes a row for every replacement this build words, MCP replacements included', async () => {
    const reasons = [
      undefined,
      'restore-failed',
      'restore-failed-catch-up',
      'mcp-servers-changed',
      'backend-changed',
      'poisoned',
      'some-future-reason'
    ]
    const resume = await resolveAcpLaunchResume({
      agent: 'antigravity',
      sessionId: 'chat',
      dialect: ANTIGRAVITY_LAUNCH_SPEC.dialect,
      providerHandleChain: reasons.map((reason, index) => link(index, reason)),
      savedSession: { hasProviderTurn: async () => false, hasRecordedItem: async () => false }
    })
    expect(resume?.lossKeys.map(({ key, reason }) => [key, reason])).toEqual([
      ['lost-1', 'restore-failed'],
      ['lost-2', 'restore-failed-catch-up'],
      ['lost-3', 'mcp-servers-changed'],
      ['lost-4', 'backend-changed'],
      ['lost-5', 'poisoned']
    ])
  })
})
