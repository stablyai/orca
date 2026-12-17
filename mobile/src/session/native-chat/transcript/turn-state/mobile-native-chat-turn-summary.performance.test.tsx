// STA-29494 (#71162): streaming updates recomputed every turn summary with quadratic block spreads
// and returned fresh summary objects, defeating row memoization for every settled turn bar row.
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { equalMobileNativeChatRowContent } from '../projection/mobile-native-chat-row-projection'
import type { MobileNativeChatRowContentProps } from '../projection/MobileNativeChatRowItemSource'
import { useMobileNativeChatTurnDisclosure } from './use-mobile-native-chat-turn-disclosure'
import {
  mobileNativeChatTurnSummaries,
  type MobileNativeChatTurnSummary
} from './mobile-native-chat-turn-summary'

type Disclosure = ReturnType<typeof useMobileNativeChatTurnDisclosure>

function userRow(id: string, text: string, timestamp: number): NativeChatMessage {
  return {
    id,
    role: 'user',
    blocks: [{ type: 'text', text }],
    timestamp,
    source: 'transcript'
  }
}

function assistantToolRow(
  id: string,
  callId: string,
  command: string,
  timestamp: number
): NativeChatMessage {
  return {
    id,
    role: 'assistant',
    blocks: [
      { type: 'tool-call', name: 'Bash', callId, input: { command }, state: 'completed' },
      { type: 'tool-result', callId, output: 'ok', isError: false }
    ],
    timestamp,
    source: 'transcript'
  }
}

function assistantTextRow(id: string, text: string, timestamp: number): NativeChatMessage {
  return {
    id,
    role: 'assistant',
    blocks: [{ type: 'text', text }],
    timestamp,
    source: 'transcript'
  }
}

let tree: ReactTestRenderer | null = null
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
})

it('preserves settled turn summary identity and skips settled row re-renders across 20 streaming updates', () => {
  const settledCount = 10
  const toolRowsPerTurn = 10
  const baseRows: NativeChatMessage[] = []
  const settledUserIds: string[] = []
  const settledTurns = new Map<string, { startedAt: number; workedSeconds: number }>()
  let ts = 1_000

  for (let turn = 0; turn < settledCount; turn += 1) {
    const uid = `u-${turn}`
    settledUserIds.push(uid)
    settledTurns.set(uid, { startedAt: ts, workedSeconds: 12 + turn })
    baseRows.push(userRow(uid, `Prompt ${turn}`, ts))
    ts += 100
    for (let step = 0; step < toolRowsPerTurn; step += 1) {
      baseRows.push(
        assistantToolRow(`t-${turn}-${step}`, `c-${turn}-${step}`, `echo ${turn}-${step}`, ts)
      )
      ts += 100
    }
    baseRows.push(assistantTextRow(`a-${turn}`, `Answer ${turn}`, ts))
    ts += 100
  }

  const liveUser = userRow('u-live', 'Live prompt', ts)
  ts += 100
  const liveTool = assistantToolRow('t-live-0', 'c-live-0', 'pnpm test', ts)
  ts += 100

  let latest: Disclosure | null = null
  function Harness({ messages }: { messages: NativeChatMessage[] }): null {
    latest = useMobileNativeChatTurnDisclosure({
      messages,
      enabled: true,
      isWorking: true,
      workingStartedAt: ts,
      settledTurns,
      scopeKey: 'perf-turn-summary'
    })
    return null
  }

  const rowPropsFor = (disclosure: Disclosure, uid: string): MobileNativeChatRowContentProps => {
    const index = disclosure.listMessages.findIndex((row) => row.id === uid)
    const message = disclosure.listMessages[index]!
    return {
      ...disclosure.resolveRow(index, message),
      message,
      rowKey: message.id,
      scope: 'perf-turn-summary',
      source: null
    }
  }

  const initialStream = assistantTextRow('a-live', 'Token 0', ts + 10)
  act(() => {
    tree = create(
      createElement(Harness, { messages: [...baseRows, liveUser, liveTool, initialStream] })
    )
  })

  const previousSummaries = new Map<string, MobileNativeChatTurnSummary | undefined>()
  const previousRowProps = new Map<string, MobileNativeChatRowContentProps>()
  for (const uid of settledUserIds) {
    const props = rowPropsFor(latest!, uid)
    expect(props.turnSummary).toEqual({
      clauses: [{ category: 'unknown', count: 10 }],
      failed: 0,
      workers: 0
    })
    previousSummaries.set(uid, props.turnSummary)
    previousRowProps.set(uid, props)
  }

  let changedSummaryIdentities = 0
  let settledRowReRenders = 0

  for (let tick = 1; tick <= 20; tick += 1) {
    const streaming = assistantTextRow('a-live', `Token ${tick}`, ts + 10 + tick)
    act(() => {
      tree!.update(
        createElement(Harness, { messages: [...baseRows, liveUser, liveTool, streaming] })
      )
    })
    for (const uid of settledUserIds) {
      const nextProps = rowPropsFor(latest!, uid)
      if (nextProps.turnSummary !== previousSummaries.get(uid)) {
        changedSummaryIdentities += 1
      }
      if (!equalMobileNativeChatRowContent(previousRowProps.get(uid)!, nextProps)) {
        settledRowReRenders += 1
      }
      previousSummaries.set(uid, nextProps.turnSummary)
      previousRowProps.set(uid, nextProps)
    }
  }

  // Before the fix: changedSummaryIdentities = 200 and settledRowReRenders = 200 across 20 ticks.
  expect(changedSummaryIdentities).toBe(0)
  expect(settledRowReRenders).toBe(0)
})

it('reuses per-turn summary objects across calls when a 100-tool-row turn is unchanged', () => {
  const rows: NativeChatMessage[] = [userRow('u0', 'Run 100 steps', 1_000)]
  const turnKeys: (string | undefined)[] = ['u0']
  for (let step = 0; step < 100; step += 1) {
    rows.push(assistantToolRow(`t-${step}`, `c-${step}`, `echo ${step}`, 1_100 + step))
    turnKeys.push('u0')
  }
  const first = mobileNativeChatTurnSummaries(rows, turnKeys)
  const second = mobileNativeChatTurnSummaries(
    [...rows, userRow('u1', 'Next', 3_000)],
    [...turnKeys, 'u1']
  )

  expect(first.get('u0')).toEqual({
    clauses: [{ category: 'unknown', count: 100 }],
    failed: 0,
    workers: 0
  })
  expect(second.get('u0')).toBe(first.get('u0'))
})
