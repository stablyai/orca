import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { useMobileNativeChatTurnDisclosure } from './use-mobile-native-chat-turn-disclosure'

type Disclosure = ReturnType<typeof useMobileNativeChatTurnDisclosure>

function userRow(id: string, text: string, timestamp = 1_000): NativeChatMessage {
  return { id, role: 'user', blocks: [{ type: 'text', text }], timestamp, source: 'transcript' }
}

function assistantRow(
  id: string,
  blocks: NativeChatMessage['blocks'],
  timestamp = 2_000
): NativeChatMessage {
  return { id, role: 'assistant', blocks, timestamp, source: 'transcript' }
}

function systemRow(
  id: string,
  blocks: NativeChatMessage['blocks'],
  timestamp = 2_000
): NativeChatMessage {
  return { id, role: 'system', blocks, timestamp, source: 'transcript' }
}

let tree: ReactTestRenderer | null = null
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
})

function discloseSettled(
  messages: NativeChatMessage[],
  turnKey: string
): {
  read: () => Disclosure
  expand: () => void
} {
  let latest: Disclosure | null = null
  const settledTurns = new Map([[turnKey, { startedAt: 1_000, workedSeconds: 12 }]])
  function Probe(): null {
    latest = useMobileNativeChatTurnDisclosure({
      messages,
      enabled: true,
      isWorking: false,
      workingStartedAt: null,
      settledTurns,
      scopeKey: `reports:${turnKey}`
    })
    return null
  }
  act(() => {
    tree = create(createElement(Probe))
  })
  return {
    read: () => latest!,
    expand: () => {
      act(() => {
        latest!.onToggleTurn(turnKey)
      })
    }
  }
}

function isFoldedAway(disclosure: Disclosure, message: NativeChatMessage): boolean {
  const index = disclosure.listMessages.findIndex((row) => row.id === message.id)
  expect(index).toBeGreaterThanOrEqual(0)
  return disclosure.resolveRow(index, message).foldedAway === true
}

describe('settled turn finished-work report visibility on mobile', () => {
  it('folds completed background reports when collapsed and tells them by their step when expanded', () => {
    const ask = userRow('u-bg', 'Run the build in background')
    const launch = assistantRow('a-launch', [
      {
        type: 'tool-call',
        name: 'Bash',
        callId: 'call-bg-1',
        input: { command: 'pnpm build', run_in_background: true },
        state: 'completed'
      },
      { type: 'tool-result', callId: 'call-bg-1', output: 'Running in background', isError: false }
    ])
    const report = systemRow('s-bg-report', [
      { type: 'text', text: 'Build completed cleanly in 12s' },
      {
        type: 'background-task',
        taskId: 'task-bg-1',
        parentToolUseId: 'call-bg-1',
        kind: 'command',
        label: 'pnpm build',
        state: 'done',
        summary: 'Build completed cleanly in 12s',
        outputFile: '/tmp/orca/tasks/task-bg-1.output',
        startedAt: 1_000,
        settledAt: 13_000
      }
    ])
    const answer = assistantRow('a-done', [{ type: 'text', text: 'Build finished.' }], 3_000)

    const { read, expand } = discloseSettled([ask, launch, report, answer], ask.id)
    expect(isFoldedAway(read(), report)).toBe(true)

    // One command, one row: the step shows and its sheet carries the outcome and output path.
    expand()
    expect(isFoldedAway(read(), launch)).toBe(false)
    expect(isFoldedAway(read(), report)).toBe(true)
  })

  it('tells a silent finished background command by its step when expanded', () => {
    const ask = userRow('u-bg-silent', 'Run background job')
    const launch = assistantRow('a-bg-silent-launch', [
      {
        type: 'tool-call',
        name: 'Bash',
        callId: 'call-silent',
        input: { command: 'sleep 120', run_in_background: true },
        state: 'completed'
      },
      {
        type: 'tool-result',
        callId: 'call-silent',
        output: 'Running in background',
        isError: false
      }
    ])
    const report = systemRow('s-bg-silent', [
      {
        type: 'background-task',
        taskId: 'call-silent',
        parentToolUseId: 'call-silent',
        kind: 'command',
        label: 'sleep 120',
        state: 'done',
        startedAt: 1_000,
        settledAt: 121_000
      }
    ])
    const answer = assistantRow('a-silent-done', [{ type: 'text', text: 'Finished.' }], 3_000)

    const { read, expand } = discloseSettled([ask, launch, report, answer], ask.id)
    expect(isFoldedAway(read(), report)).toBe(true)

    // The step's row carries the task's state and duration.
    expand()
    expect(isFoldedAway(read(), launch)).toBe(false)
    expect(isFoldedAway(read(), report)).toBe(true)
  })

  it('folds a subagent-only group when collapsed and shows it when expanded so role, model, tokens, and saved result are reachable', () => {
    const ask = userRow('u-sub-only', 'Inspect the helper output')
    const group = assistantRow('a-sub-only', [
      { type: 'text', text: 'Ran 1 subagent' },
      {
        type: 'subagent-group',
        groupId: 'u-sub-only',
        agents: [
          {
            id: 'helper-1',
            label: 'Codebase auditor',
            state: 'completed',
            agentType: 'Explore',
            model: 'claude-sonnet-4-6',
            tokens: 14_200,
            lastMessage: 'Found two unused hooks.',
            startedAt: 1_000,
            settledAt: 9_000
          }
        ]
      }
    ])
    const answer = assistantRow('a-sub-done', [{ type: 'text', text: 'Audit complete.' }], 3_000)

    const { read, expand } = discloseSettled([ask, group, answer], ask.id)
    expect(read().resolveRow(0, ask).turnKey).toBe(ask.id)
    expect(isFoldedAway(read(), group)).toBe(true)

    expand()
    expect(isFoldedAway(read(), group)).toBe(false)
  })

  it('keeps helper reports visible in expanded history even when parallel helpers share the same short answer', () => {
    const ask = userRow('u-parallel', 'Review two areas in parallel')
    const steps = assistantRow('a-parallel-steps', [
      {
        type: 'tool-call',
        name: 'Agent',
        callId: 'call-fg',
        input: { prompt: 'Review auth' },
        state: 'completed'
      },
      { type: 'tool-result', callId: 'call-fg', output: 'No issues found.', isError: false },
      {
        type: 'tool-call',
        name: 'Agent',
        callId: 'call-bg',
        input: { prompt: 'Review billing' },
        state: 'completed'
      },
      {
        type: 'tool-result',
        callId: 'call-bg',
        output: 'Async agent launched successfully.',
        isError: false
      }
    ])
    const bgHelper = assistantRow('a-bg-helper', [
      { type: 'text', text: 'Ran 1 subagent' },
      {
        type: 'subagent-group',
        groupId: 'u-parallel',
        agents: [
          {
            id: 'helper-bg',
            label: 'Billing review',
            state: 'completed',
            lastMessage: 'No issues found.',
            startedAt: 1_000,
            settledAt: 42_000
          }
        ]
      }
    ])
    const answer = assistantRow('a-parallel-done', [{ type: 'text', text: 'Both clean.' }], 3_000)

    const { read, expand } = discloseSettled([ask, steps, bgHelper, answer], ask.id)
    expect(isFoldedAway(read(), bgHelper)).toBe(true)

    expand()
    expect(isFoldedAway(read(), steps)).toBe(false)
    expect(isFoldedAway(read(), bgHelper)).toBe(false)
  })

  it('still keeps running or failed background work visible outside a collapsed settled turn', () => {
    const ask = userRow('u-adverse', 'Run checks')
    const failedTask = systemRow('s-failed-task', [
      {
        type: 'background-task',
        taskId: 'task-fail',
        kind: 'command',
        label: 'pnpm test',
        state: 'blocked',
        error: 'exit 1'
      }
    ])
    const runningHelper = assistantRow('a-running-helper', [
      {
        type: 'subagent-group',
        groupId: 'u-adverse',
        agents: [{ id: 'helper-live', label: 'Watcher', state: 'working', startedAt: 1_000 }]
      }
    ])
    const answer = assistantRow(
      'a-adverse-done',
      [{ type: 'text', text: 'Checks started.' }],
      3_000
    )

    const { read } = discloseSettled([ask, failedTask, runningHelper, answer], ask.id)
    expect(isFoldedAway(read(), failedTask)).toBe(false)
    expect(isFoldedAway(read(), runningHelper)).toBe(false)
  })

  it('collapses settled background command rows into a single active-turn work run while keeping still-running ones visible', () => {
    const ask = userRow('u-live-bg', 'Run checks and update files')
    const cmd1 = assistantRow('a-live-cmd1', [
      {
        type: 'tool-call',
        name: 'Bash',
        callId: 'call-live-1',
        input: { command: 'pnpm test' },
        state: 'completed'
      },
      {
        type: 'tool-result',
        callId: 'call-live-1',
        output: 'Running in background',
        isError: false
      }
    ])
    const doneBg = systemRow('s-live-done', [
      {
        type: 'background-task',
        taskId: 'call-live-1',
        parentToolUseId: 'call-live-1',
        kind: 'command',
        label: 'pnpm test',
        state: 'done',
        startedAt: 1_000,
        settledAt: 45_000
      }
    ])
    const cmd2 = assistantRow('a-live-cmd2', [
      {
        type: 'tool-call',
        name: 'Read',
        callId: 'call-live-2',
        input: { file_path: 'src/app.ts' },
        state: 'completed'
      },
      { type: 'tool-result', callId: 'call-live-2', output: 'ok', isError: false }
    ])
    const runningBg = systemRow('s-live-running', [
      {
        type: 'background-task',
        taskId: 'call-live-2',
        parentToolUseId: 'call-live-2',
        kind: 'command',
        label: 'pnpm build',
        state: 'working',
        startedAt: 46_000
      }
    ])

    let latest: Disclosure | null = null
    const messages = [ask, cmd1, doneBg, cmd2, runningBg]
    function Probe(): null {
      latest = useMobileNativeChatTurnDisclosure({
        messages,
        enabled: true,
        isWorking: true,
        workingStartedAt: 1_000,
        settledTurns: new Map(),
        scopeKey: 'reports:live-bg'
      })
      return null
    }
    act(() => {
      tree = create(createElement(Probe))
    })

    // The settled background task row is folded away so cmd1 and cmd2 merge into one workRun.
    expect(isFoldedAway(latest!, doneBg)).toBe(true)
    const cmd1Index = latest!.listMessages.findIndex((row) => row.id === cmd1.id)
    const cmd2Index = latest!.listMessages.findIndex((row) => row.id === cmd2.id)
    expect(latest!.resolveRow(cmd1Index, cmd1).workRun?.map((row) => row.id)).toEqual([
      cmd1.id,
      cmd2.id
    ])
    expect(latest!.resolveRow(cmd2Index, cmd2).joinsWorkRun).toBe(true)
    // Still-running background tasks remain visible in the active turn.
    expect(isFoldedAway(latest!, runningBg)).toBe(false)
  })
})
