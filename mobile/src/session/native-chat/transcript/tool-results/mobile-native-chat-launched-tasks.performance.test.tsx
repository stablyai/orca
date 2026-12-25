// STA-30212 (#71687): once any background task existed in a session, every streaming update
// rescanned every block of every message and returned a new Map from context, forcing every
// mounted MobileNativeChatToolLine to re-render across memoized transcript rows.
import { createElement, memo } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type {
  NativeChatBackgroundTaskBlock,
  NativeChatMessage
} from '../../../../../../src/shared/native-chat/native-chat-types'
import type { Translate } from '../../../../i18n/mobile-i18n'

vi.mock('react-native', () => ({
  Appearance: { getColorScheme: () => 'light', addChangeListener: () => ({ remove() {} }) },
  AppState: { addEventListener: () => ({ remove() {} }) },
  Platform: { OS: 'ios', select: (x: Record<string, unknown>) => x.ios ?? x.default },
  ScrollView: 'ScrollView',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View',
  useColorScheme: () => 'light'
}))
vi.mock('expo-localization', () => ({ getLocales: () => [{ languageTag: 'en-US' }] }))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: () => Promise.resolve(null),
    setItem: () => Promise.resolve(),
    removeItem: () => Promise.resolve()
  }
}))

import type { MobileNativeChatLaunchedTaskValue } from './mobile-native-chat-launched-tasks'

const { MobileNativeChatLaunchedTasksProvider, useMobileNativeChatLaunchedTask } =
  await import('./mobile-native-chat-launched-tasks')

const identityT: Translate = (_key, defaultValue, options) => {
  let out = defaultValue ?? ''
  if (options) {
    for (const [k, v] of Object.entries(options)) {
      out = out.replaceAll(`{{${k}}}`, String(v))
    }
  }
  return out
}

function toolRow(id: string, callId: string, timestamp: number): NativeChatMessage {
  return {
    id,
    role: 'assistant',
    blocks: [
      { type: 'tool-call', name: 'Bash', callId, input: { command: `echo ${callId}` } },
      { type: 'tool-result', callId, output: 'ok', isError: false }
    ],
    timestamp,
    source: 'transcript'
  }
}

function taskRow(
  id: string,
  block: NativeChatBackgroundTaskBlock,
  timestamp: number
): NativeChatMessage {
  return {
    id,
    role: 'assistant',
    blocks: [block],
    timestamp,
    source: 'transcript'
  }
}

function textRow(id: string, text: string, timestamp: number): NativeChatMessage {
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

it('does not re-render unrelated tool lines across streaming updates or single-task updates (STA-30212)', () => {
  const renders = new Map<string, number>()
  const latest = new Map<string, MobileNativeChatLaunchedTaskValue | null>()

  const ToolLineConsumer = memo(function ToolLineConsumer({ callId }: { callId: string }) {
    renders.set(callId, (renders.get(callId) ?? 0) + 1)
    latest.set(callId, useMobileNativeChatLaunchedTask(callId, identityT))
    return null
  })

  const callIds = Array.from({ length: 20 }, (_, i) => `call-${i}`)
  const StaticToolList = memo(function StaticToolList({ ids }: { ids: readonly string[] }) {
    return createElement(
      'View',
      null,
      ids.map((callId) => createElement(ToolLineConsumer, { key: callId, callId }))
    )
  })

  const baseRows: NativeChatMessage[] = callIds.map((callId, i) =>
    toolRow(`tool-${i}`, callId, 1_000 + i)
  )
  const runningTask: NativeChatBackgroundTaskBlock = {
    type: 'background-task',
    taskId: 'bg-0',
    kind: 'command',
    label: 'pnpm dev',
    state: 'working',
    parentToolUseId: 'call-0',
    startedAt: 2_000
  }
  const bgRowIndex = baseRows.length
  baseRows.push(taskRow('bg-row-0', runningTask, 2_000))

  const children = createElement(StaticToolList, { ids: callIds })

  act(() => {
    tree = create(
      <MobileNativeChatLaunchedTasksProvider
        rows={[...baseRows, textRow('stream', 'Token 0', 3_000)]}
      >
        {children}
      </MobileNativeChatLaunchedTasksProvider>
    )
  })

  expect(latest.get('call-0')).toEqual({
    words: 'working',
    running: true,
    stopped: false,
    result: { sentence: null, output: null, path: null }
  })
  for (const callId of callIds.slice(1)) {
    expect(latest.get(callId)).toBeNull()
  }
  const initialTotalRenders = Array.from(renders.values()).reduce((sum, n) => sum + n, 0)
  expect(initialTotalRenders).toBe(20)

  // 1. Stream 20 assistant text deltas while the background task exists unchanged.
  renders.clear()
  for (let tick = 1; tick <= 20; tick += 1) {
    act(() => {
      tree!.update(
        <MobileNativeChatLaunchedTasksProvider
          rows={[...baseRows, textRow('stream', `Token ${tick}`, 3_000 + tick)]}
        >
          {children}
        </MobileNativeChatLaunchedTasksProvider>
      )
    })
  }
  // Before fix: 20 consumers * 20 streaming ticks = 400 re-renders.
  const streamingRenders = Array.from(renders.values()).reduce((sum, n) => sum + n, 0)
  expect(streamingRenders).toBe(0)

  // 2. Update call-0's background task to done: only call-0 may re-render.
  renders.clear()
  const finishedTask: NativeChatBackgroundTaskBlock = {
    ...runningTask,
    state: 'done',
    summary: 'Server exited cleanly',
    settledAt: 5_000
  }
  const updatedRows = [...baseRows]
  updatedRows[bgRowIndex] = taskRow('bg-row-0', finishedTask, 2_000)
  act(() => {
    tree!.update(
      <MobileNativeChatLaunchedTasksProvider
        rows={[...updatedRows, textRow('stream', 'Token 20', 3_020)]}
      >
        {children}
      </MobileNativeChatLaunchedTasksProvider>
    )
  })
  expect(renders.get('call-0')).toBe(1)
  expect(Array.from(renders.values()).reduce((sum, n) => sum + n, 0)).toBe(1)
  expect(latest.get('call-0')).toEqual({
    words: 'done · 3s',
    running: false,
    stopped: false,
    result: { sentence: 'Server exited cleanly', output: null, path: null }
  })

  // 3. Starting and then resuming a second task for call-1 re-renders only call-1 (never call-0 or call-2..19).
  renders.clear()
  const secondTask: NativeChatBackgroundTaskBlock = {
    type: 'background-task',
    taskId: 'bg-1',
    kind: 'command',
    label: 'pnpm test',
    state: 'working',
    parentToolUseId: 'call-1',
    startedAt: 6_000
  }
  const withTwoTasks = [...updatedRows, taskRow('bg-row-1', secondTask, 6_000)]
  act(() => {
    tree!.update(
      <MobileNativeChatLaunchedTasksProvider
        rows={[...withTwoTasks, textRow('stream', 'Token 21', 3_021)]}
      >
        {children}
      </MobileNativeChatLaunchedTasksProvider>
    )
  })
  expect(renders.get('call-1')).toBe(1)
  expect(renders.get('call-0')).toBeUndefined()
  expect(Array.from(renders.values()).reduce((sum, n) => sum + n, 0)).toBe(1)
  expect(latest.get('call-1')?.running).toBe(true)

  renders.clear()
  const resumedSecondTask: NativeChatBackgroundTaskBlock = {
    ...secondTask,
    taskId: 'bg-1-resumed',
    state: 'idle',
    settledAt: 9_000
  }
  const withResumedSecondTask = [...withTwoTasks, taskRow('bg-row-2', resumedSecondTask, 9_000)]
  act(() => {
    tree!.update(
      <MobileNativeChatLaunchedTasksProvider
        rows={[...withResumedSecondTask, textRow('stream', 'Token 22', 3_022)]}
      >
        {children}
      </MobileNativeChatLaunchedTasksProvider>
    )
  })
  expect(renders.get('call-1')).toBe(1)
  expect(Array.from(renders.values()).reduce((sum, n) => sum + n, 0)).toBe(1)
  expect(latest.get('call-1')).toEqual({
    words: 'stopped · 3s',
    running: false,
    stopped: true,
    result: { sentence: null, output: null, path: null }
  })

  // 4. Re-delivering a structurally identical task block (e.g. transcript reload) triggers 0 re-renders.
  renders.clear()
  const reloadedRows = [...withResumedSecondTask]
  reloadedRows[bgRowIndex] = taskRow('bg-row-0', { ...finishedTask }, 2_000)
  act(() => {
    tree!.update(
      <MobileNativeChatLaunchedTasksProvider
        rows={[...reloadedRows, textRow('stream', 'Token 23', 3_023)]}
      >
        {children}
      </MobileNativeChatLaunchedTasksProvider>
    )
  })
  expect(Array.from(renders.values()).reduce((sum, n) => sum + n, 0)).toBe(0)

  // 5. Clearing rows removes call-0 and call-1's tasks and re-renders only those two consumers.
  renders.clear()
  act(() => {
    tree!.update(
      <MobileNativeChatLaunchedTasksProvider rows={[]}>
        {children}
      </MobileNativeChatLaunchedTasksProvider>
    )
  })
  expect(renders.get('call-0')).toBe(1)
  expect(renders.get('call-1')).toBe(1)
  expect(Array.from(renders.values()).reduce((sum, n) => sum + n, 0)).toBe(2)
  expect(latest.get('call-0')).toBeNull()
  expect(latest.get('call-1')).toBeNull()
})
