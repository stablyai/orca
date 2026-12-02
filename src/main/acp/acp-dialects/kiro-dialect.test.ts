import { expect, it } from 'vitest'
import { isAdmissibleAgentSessionContextUsage } from '../../../shared/agent-session/conversation-context/agent-session-context-usage-schema'
import { acpSessionSlashCommand } from '../options/acp-session-slash-command'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { KIRO_ACP_DIALECT } from './kiro-dialect'

it('classifies Kiro ACP skills separately from bundled custom agents', () => {
  expect(
    acpSessionSlashCommand(
      {
        name: 'tdd',
        description: 'Run test-driven workflow',
        input: { hint: 'optional context' },
        _meta: { kiro: { type: 'skill', resource: { resourceType: 'skill' } } }
      },
      KIRO_ACP_DIALECT,
      false
    )
  ).toEqual({
    name: 'tdd',
    kind: 'skill',
    description: 'Run test-driven workflow',
    argumentHint: 'optional context'
  })

  expect(
    acpSessionSlashCommand(
      {
        name: 'general-task-execution',
        description: 'General-purpose sub-agent',
        input: { hint: 'task to delegate' },
        _meta: { kiro: { type: 'custom-agent', resource: { resourceType: 'agent' } } }
      },
      KIRO_ACP_DIALECT,
      false
    )
  ).toEqual({
    name: 'general-task-execution',
    kind: 'command',
    description: 'General-purpose sub-agent',
    argumentHint: 'task to delegate'
  })
})

it("persists Kiro V3's context share, which it states only as a percentage", () => {
  const lane = new AcpTimelineTranslator({ sessionId: 'sess-1', dialect: KIRO_ACP_DIALECT })
  const info = (kiro: unknown) => ({
    sessionId: 'sess-1',
    update: { sessionUpdate: 'session_info_update', _meta: { kiro } }
  })
  // Shape kiro-cli 3.8.1 sends after session/new, breakdown trimmed.
  const captured = info({
    contextUsage: { usagePercentage: 0.9, summarizationThreshold: 80 },
    breakdown: {
      tools: { tokens: 5316, percent: 0.5 },
      yourPrompts: { tokens: 4401, percent: 0.4 }
    },
    kind: 'context_usage',
    usagePercentage: 0.9,
    summarizationThreshold: 80
  })
  const usages = [captured, info({ kind: 'display_error', message: 'boom' })]
    .flatMap((params, index) => lane.notification('session/update', params, index + 1))
    .flatMap((event) => (event.type === 'context.usage' ? [event.usage] : []))
  expect(usages).toEqual([{ used: { kind: 'percentage', percentage: 0.9, capturedAt: 1 } }])
  expect(isAdmissibleAgentSessionContextUsage(usages[0])).toBe(true)
})
