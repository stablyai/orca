import { describe, expect, it } from 'vitest'
import {
  agentJournalTurnRowReservedBytes,
  resolveAgentJournalTurnRowWrite
} from '../../../main/native-chat/agent-session-timeline/agent-journal-turn-row-revision'
import type { AgentJournalItemIdentity } from '../journal/agent-session-journal-identity'
import type {
  AgentJournalRenderItem,
  AgentJournalTurnItem
} from '../journal/agent-session-journal-types'
import {
  boundContextCategories,
  contextUsageReset,
  sameAgentSessionContextUsage,
  sameAgentSessionContextUsageFacts,
  type AgentSessionContextLastRequest,
  type AgentSessionContextUsage,
  type AgentSessionContextUsageCategory,
  type AgentSessionContextUsed
} from './agent-session-context-usage'
import {
  AgentSessionContextUsageSchema,
  isAdmissibleAgentSessionContextUsage
} from './agent-session-context-usage-schema'
import {
  latestStructuredAgentContextFacts,
  selectStructuredAgentContextUsage,
  selectStructuredAgentContextUsagePending
} from './structured-agent-session-context-usage'

function report(
  usedTokens: number,
  capturedAt: number,
  categories: AgentSessionContextUsageCategory[] = []
): Extract<AgentSessionContextUsed, { kind: 'report' }> {
  return {
    kind: 'report',
    model: 'unknown',
    usedTokens,
    windowTokens: 512_000,
    percentage: 0,
    categories,
    capturedAt
  }
}

function measured(cacheReadTokens: number, capturedAt: number): AgentSessionContextLastRequest {
  return { kind: 'measured', cacheReadTokens, freshInputTokens: 5_700, capturedAt }
}

function row(sequence: number, contextUsage: AgentSessionContextUsage): AgentJournalRenderItem {
  return {
    itemId: `turn-${sequence}`,
    sequence,
    revision: 1,
    observedAt: sequence,
    body: { kind: 'turn', turnId: `t${sequence}`, state: 'completed', contextUsage }
  }
}

const children = (count: number, tokens: (index: number) => number) =>
  Array.from({ length: count }, (_, index) => ({ name: `tool-${index}`, tokens: tokens(index) }))

describe('context usage contract', () => {
  it('round-trips every new field, and readings without them', () => {
    const usage: AgentSessionContextUsage = {
      window: { tokens: 512_000, capturedAt: 1 },
      used: {
        kind: 'report',
        model: 'unknown',
        usedTokens: 260_800,
        windowTokens: 512_000,
        percentage: 50.9,
        breakdownEstimated: true,
        categories: [
          {
            id: 'system_tools',
            name: 'Tools',
            tokens: 13_500,
            children: [{ id: 'shell', name: 'run_command', tokens: 1_900 }],
            childrenRest: { count: 17, tokens: 6_200 }
          }
        ],
        capturedAt: 1
      },
      lastRequest: { kind: 'measured', cacheReadTokens: 0, freshInputTokens: 5_700, capturedAt: 1 }
    }
    expect(AgentSessionContextUsageSchema.parse(JSON.parse(JSON.stringify(usage)))).toEqual(usage)
    expect(isAdmissibleAgentSessionContextUsage(contextUsageReset(1))).toBe(true)
    expect(isAdmissibleAgentSessionContextUsage({ used: { kind: 'unknown', capturedAt: 1 } })).toBe(
      true
    )
  })

  it('cuts an oversized breakdown down to what the schema admits instead of losing it', () => {
    const categories: AgentSessionContextUsageCategory[] = Array.from(
      { length: 70 },
      (_, index) => ({
        id: 'i'.repeat(33),
        name: `${index} ${'n'.repeat(90)}`,
        tokens: 100_000,
        children: children(12, (child) => 100 * (index + 1) + child).map((child) => ({
          ...child,
          id: 'c'.repeat(33),
          name: `${child.name} ${'x'.repeat(80)}`
        }))
      })
    )
    expect(isAdmissibleAgentSessionContextUsage({ used: report(1, 1, categories) })).toBe(false)

    const bounded = boundContextCategories(categories)

    expect(isAdmissibleAgentSessionContextUsage({ used: report(1, 1, bounded) })).toBe(true)
    expect(bounded).toHaveLength(64)
    // The largest children survive: eight each in the last five categories.
    expect(bounded.map((category) => category.children?.length ?? 0)).toEqual([
      ...Array<number>(59).fill(0),
      8,
      8,
      8,
      8,
      8
    ])
    expect(boundContextCategories(bounded)).toEqual(bounded)
  })

  it('bounds the report-wide total by folding the smallest children first', () => {
    const bounded = boundContextCategories([
      { name: 'Small', tokens: 36, children: children(8, (index) => index + 1) },
      ...['A', 'B', 'C', 'D'].map((name) => ({
        name,
        tokens: 8_036,
        children: children(8, (index) => 1_001 + index)
      })),
      { name: 'E', tokens: 200, children: children(2, () => 100) },
      { name: 'F', tokens: 1_000, children: children(10, () => 100) }
    ])
    const [small, , , , , e, f] = bounded
    // 50 children: F loses two to its own cap, then the eight smallest all come out of Small.
    expect(small).toEqual({ name: 'Small', tokens: 36 })
    expect(e?.children).toHaveLength(2)
    expect(f).toMatchObject({ childrenRest: { count: 4, tokens: 400 } })
    expect(f?.children).toHaveLength(6)
    expect(bounded.reduce((sum, { children: kept }) => sum + (kept?.length ?? 0), 0)).toBe(40)
  })

  it('drops children that restate their category or do not fit inside it', () => {
    expect(
      boundContextCategories([
        { id: 'skills', name: 'Skills', tokens: 10, children: [{ name: 'skills', tokens: 10 }] },
        { id: 'mcp_tools', name: 'MCP', tokens: 10, children: [{ name: 'github', tokens: 10 }] },
        { name: 'Rounded', tokens: 100, children: children(2, () => 52.5) },
        { name: 'Overshoot', tokens: 100, children: children(2, () => 53) },
        { name: 'Unreadable', tokens: Number.NaN },
        {
          name: 'Partly unreadable',
          tokens: 10,
          children: [
            { name: 'bad', tokens: Number.NaN },
            { name: ' ', tokens: 1 },
            { name: 'good', tokens: 9 }
          ]
        }
      ])
    ).toEqual([
      { id: 'skills', name: 'Skills', tokens: 10 },
      { id: 'mcp_tools', name: 'MCP', tokens: 10, children: [{ name: 'github', tokens: 10 }] },
      {
        name: 'Rounded',
        tokens: 100,
        children: [
          { name: 'tool-0', tokens: 52.5 },
          { name: 'tool-1', tokens: 52.5 }
        ]
      },
      { name: 'Overshoot', tokens: 100 },
      { name: 'Partly unreadable', tokens: 10, children: [{ name: 'good', tokens: 9 }] }
    ])
  })

  it('treats a change in the split or the breakdown alone as a different reading', () => {
    const used = (childTokens: number) =>
      report(100, 1, [
        { name: 'Tools', tokens: 50, children: [{ name: 'run_command', tokens: childTokens }] }
      ])
    const base: AgentSessionContextUsage = { used: used(10), lastRequest: measured(90, 1) }
    for (const same of [sameAgentSessionContextUsage, sameAgentSessionContextUsageFacts]) {
      expect(same(base, structuredClone(base))).toBe(true)
      expect(same(base, { ...base, lastRequest: measured(80, 1) })).toBe(false)
      expect(same(base, { ...base, lastRequest: { kind: 'unknown', capturedAt: 1 } })).toBe(false)
      expect(same(base, { used: base.used })).toBe(false)
      expect(same(base, { ...base, used: used(11) })).toBe(false)
      expect(same(base, { ...base, used: { ...used(10), breakdownEstimated: true } })).toBe(false)
    }
    const later = { ...base, lastRequest: measured(90, 2) }
    expect(sameAgentSessionContextUsageFacts(base, later)).toBe(true)
    expect(sameAgentSessionContextUsage(base, later)).toBe(false)
  })
})

describe('turn row writes', () => {
  const identity: AgentJournalItemIdentity = {
    provider: 'claude',
    sessionId: 'session',
    uuid: 'turn-1'
  }

  function write(current: AgentSessionContextUsage, next: AgentSessionContextUsage) {
    const body: AgentJournalTurnItem = {
      kind: 'turn',
      turnId: 't1',
      state: 'running',
      contextUsage: current
    }
    const target = { identity }
    return resolveAgentJournalTurnRowWrite(
      { itemBody: () => body, newestTurn: () => null, contextWindowHeld: () => true },
      target,
      { contextUsage: next },
      agentJournalTurnRowReservedBytes(target, { contextUsage: next })
    )?.body.contextUsage
  }

  it('does not revive the split from before a reset when a report replaces the count', () => {
    const before = { used: report(200_000, 1), lastRequest: measured(190_000, 1) }
    const reset = write(before, contextUsageReset(2))
    const after = write(reset!, { used: report(20_000, 3) })
    expect(after?.lastRequest).toEqual({ kind: 'unknown', capturedAt: 2 })
    expect(selectStructuredAgentContextUsage([row(1, after!)])).toMatchObject({
      usedTokens: 20_000,
      lastRequest: { kind: 'unknown' }
    })
  })

  it('reserves room for the largest breakdown already on the row', () => {
    const wide = '\u0000'
    const largest = {
      used: report(
        1,
        1,
        Array.from({ length: 64 }, (_, index) => ({
          id: wide.repeat(32),
          name: wide.repeat(80),
          tokens: Number.MAX_VALUE,
          childrenRest: { count: Number.MAX_VALUE, tokens: Number.MAX_VALUE },
          children: Array.from({ length: index < 5 ? 8 : 0 }, () => ({
            id: wide.repeat(32),
            name: wide.repeat(64),
            tokens: Number.MAX_VALUE
          }))
        }))
      )
    }
    expect(isAdmissibleAgentSessionContextUsage(largest)).toBe(true)
    expect(write(largest, { lastRequest: measured(1, 1) })).toEqual({
      ...largest,
      lastRequest: measured(1, 1)
    })
  })
})

describe('reading the newest facts', () => {
  it('drops a split from an older row than the count, in any iteration order', () => {
    const older = row(1, { used: report(100, 1), lastRequest: measured(90, 1) })
    const newer = row(2, { used: report(200, 2) })
    for (const items of [
      [older, newer],
      [newer, older]
    ]) {
      expect(latestStructuredAgentContextFacts(items)).toEqual({ used: report(200, 2) })
    }
    expect(latestStructuredAgentContextFacts([older])).toEqual({
      used: report(100, 1),
      lastRequest: measured(90, 1)
    })
  })

  it('never pairs a loaded or live count with an older split', () => {
    const older = { used: report(100, 1), lastRequest: measured(90, 1) }
    const loaded = [row(5, { used: report(200, 5) })]

    expect(selectStructuredAgentContextUsage(loaded, older)?.lastRequest).toBeUndefined()
    expect(selectStructuredAgentContextUsage([], older)?.lastRequest).toEqual(measured(90, 1))

    const live = { used: report(300, 6) }
    const persisted = [row(5, { used: report(200, 5), lastRequest: measured(190, 5) })]
    expect(selectStructuredAgentContextUsage(persisted, undefined, 0, live)).toMatchObject({
      usedTokens: 300
    })
    expect(
      selectStructuredAgentContextUsage(persisted, undefined, 0, live)?.lastRequest
    ).toBeUndefined()

    const stale = { used: report(150, 4), lastRequest: measured(140, 4) }
    expect(selectStructuredAgentContextUsage(persisted, undefined, 0, stale)).toMatchObject({
      usedTokens: 200,
      lastRequest: measured(190, 5)
    })
  })

  it('is pending only while the newest count is voided, and keeps reading null then', () => {
    const voided = [row(1, { used: report(100, 1) }), row(2, contextUsageReset(2))]
    expect(selectStructuredAgentContextUsage(voided)).toBeNull()
    expect(selectStructuredAgentContextUsagePending(voided, undefined)).toBe(true)
    expect(
      selectStructuredAgentContextUsagePending(voided, undefined, null, { used: report(50, 3) })
    ).toBe(false)
    expect(selectStructuredAgentContextUsagePending([], undefined)).toBe(false)
    expect(selectStructuredAgentContextUsagePending([], { current: contextUsageReset(1) })).toBe(
      true
    )
  })

  it('computes one decimal from tokens and keeps a provider-stated percentage', () => {
    const used = { ...report(260_800, 1), percentage: 51 }
    expect(selectStructuredAgentContextUsage([row(1, { used })])?.percentage).toBe(50.9)
    expect(
      selectStructuredAgentContextUsage([
        row(1, { used: { kind: 'percentage', percentage: 12.34, capturedAt: 1 } })
      ])?.percentage
    ).toBe(12.34)
  })
})
