// @vitest-environment happy-dom

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { NATIVE_CHAT_DOCK_INVALIDATE_EVENT } from '../../pane/dock/native-chat-dock-fit'
import { NativeChatQueuedMessageList } from '../../queue/NativeChatQueuedMessageList'
import type { StructuredAgentSessionQueuedMessagesController } from '../../queue/use-structured-agent-session-queued-messages'
import { NativeChatThreadGoalBanner } from '../../session/goals/NativeChatThreadGoalBanner'
import { NativeChatDockedTaskList } from '../../tools/tasks/NativeChatDockedTaskList'
import {
  NativeChatComposerTrayProvider,
  NativeChatComposerTrayStack
} from './NativeChatComposerTrayStack'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const taskMessages: readonly NativeChatMessage[] = [
  {
    id: 'm1',
    role: 'assistant',
    source: 'transcript',
    timestamp: 1,
    blocks: [
      {
        type: 'tool-call',
        callId: 't1',
        name: 'TodoWrite',
        input: {
          todos: [
            { content: 'Wire the tray stack', status: 'completed' },
            { content: 'Animate upward expansion', status: 'in_progress' }
          ]
        }
      }
    ]
  }
]

function queueController(
  cards: StructuredAgentSessionQueuedMessagesController['cards']
): StructuredAgentSessionQueuedMessagesController {
  return {
    cards,
    queueCapable: true,
    holds: () => false,
    pausedIds: new Set<string>(),
    agentMail: [],
    agentMailEditable: () => false,
    mailLeads: false,
    stopping: false,
    clearCapable: true,
    pause: null,
    resume: vi.fn(async () => true),
    clear: vi.fn(async () => true),
    queuePending: null,
    pending: () => null,
    steer: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
    editCapable: false,
    editor: undefined,
    edit: vi.fn(async () => {}),
    steerHead: undefined,
    isWorking: false
  }
}

it('portals docked tasks into the tray stack and keeps subagent sheet tasks inline', () => {
  const { container } = render(
    <NativeChatComposerTrayProvider>
      <div data-transcript="">
        <NativeChatDockedTaskList messages={taskMessages} turnKeys={['turn-1']} />
      </div>
      <div data-sheet="">
        <NativeChatDockedTaskList messages={taskMessages} turnKeys={['turn-1']} inline />
      </div>
      <NativeChatComposerTrayStack />
    </NativeChatComposerTrayProvider>
  )

  const transcript = container.querySelector('[data-transcript]')!
  const sheet = container.querySelector('[data-sheet]')!
  const stack = container.querySelector('[data-native-chat-composer-tray-stack]')!

  expect(transcript.querySelector('[data-composer-tray-row]')).toBeNull()
  expect(stack.querySelectorAll('[data-composer-tray-row]')).toHaveLength(1)
  expect(stack.textContent).toContain('Tasks')
  expect(sheet.textContent).toContain('Tasks')
})

it('marks no visible tray rows when only the empty tasks slot and queue live region are mounted', () => {
  const { container } = render(
    <TooltipProvider>
      <NativeChatComposerTrayProvider>
        <NativeChatComposerTrayStack>
          <NativeChatQueuedMessageList controller={queueController([])} chatWorktreeId={null} />
        </NativeChatComposerTrayStack>
      </NativeChatComposerTrayProvider>
    </TooltipProvider>
  )

  const stack = container.querySelector<HTMLElement>('[data-native-chat-composer-tray-stack]')!
  expect(stack.querySelector('[data-native-chat-tasks-slot]')).not.toBeNull()
  expect(stack.querySelector('[aria-live="polite"]')).not.toBeNull()
  expect(stack.querySelector('[data-composer-tray-row]')).toBeNull()
  expect(stack.className).toContain('[&:not(:has([data-composer-tray-row]))]:hidden')
})

it('animates Tasks, Goal, and Queue disclosures, keeps queue mounted while collapsed, and pauses dock fit', () => {
  const invalidate = vi.fn()
  const { container } = render(
    <TooltipProvider>
      <div data-native-chat-root="">
        <NativeChatComposerTrayProvider>
          <NativeChatDockedTaskList messages={taskMessages} turnKeys={['turn-1']} />
          <div data-native-chat-dock="">
            <NativeChatComposerTrayStack>
              <NativeChatThreadGoalBanner
                goal={{
                  objective: 'Keep trays attached',
                  status: 'active',
                  tokenBudget: null,
                  tokensUsed: 0,
                  timeUsedSeconds: 12,
                  createdAt: 0,
                  updatedAt: 0,
                  checks: 1,
                  lastCheck: 'Verified alignment across viewports.'
                }}
                pending={false}
                hostChanges
                sendUnavailable={false}
                isVisible
                runningTurn={null}
                onChange={() => {}}
              />
              <NativeChatQueuedMessageList
                controller={queueController([
                  {
                    messageId: 'q1',
                    position: 0,
                    text: 'Ship the tray stack',
                    state: 'waiting',
                    hold: 'turn'
                  }
                ])}
                chatWorktreeId={null}
              />
            </NativeChatComposerTrayStack>
          </div>
        </NativeChatComposerTrayProvider>
      </div>
    </TooltipProvider>
  )

  const dock = container.querySelector('[data-native-chat-dock]')!
  dock.addEventListener(NATIVE_CHAT_DOCK_INVALIDATE_EVENT, invalidate)

  const stack = container.querySelector<HTMLElement>('[data-native-chat-composer-tray-stack]')!
  expect(stack.querySelectorAll('[data-composer-tray-row]')).toHaveLength(3)

  // Tasks uses height-animated CollapsibleContent.
  fireEvent.click(screen.getByRole('button', { name: /Tasks/i }))
  const taskContent = stack.querySelector<HTMLElement>('[data-slot="collapsible-content"]')!
  expect(taskContent.classList.contains('collapsible-height-content')).toBe(true)

  // Goal last-check uses height-animated Collapse.
  fireEvent.click(screen.getByRole('button', { name: 'Show full goal' }))
  expect(screen.getByText('Verified alignment across viewports.')).toBeTruthy()
  const goalContents = stack.querySelectorAll<HTMLElement>('[data-slot="collapsible-content"]')
  expect(goalContents.length).toBeGreaterThanOrEqual(2)

  // Queue uses keepMounted Collapse so DOM nodes stay mounted across collapse/expand.
  const queueList = stack.querySelector('ul[aria-label="Queued messages"]')!
  const queueCollapse = queueList.closest<HTMLElement>('[data-slot="collapse"]')!
  expect(queueCollapse).not.toBeNull()
  expect(queueCollapse.classList.contains('orca-collapse-mounted')).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: /^Queued/i }))
  expect(queueCollapse.hidden).toBe(true)
  expect(stack.querySelector('ul[aria-label="Queued messages"]')).toBe(queueList)
  fireEvent.click(screen.getByRole('button', { name: /^1 queued/i }))
  expect(queueCollapse.hidden).toBe(false)

  // Delegated dock-fit animation pause sets attribute on start and invalidates on end.
  act(() => {
    taskContent.dispatchEvent(new Event('animationstart', { bubbles: true }))
  })
  expect(stack.hasAttribute('data-native-chat-dock-animating')).toBe(true)

  invalidate.mockClear()
  act(() => {
    taskContent.dispatchEvent(new Event('animationend', { bubbles: true }))
  })
  expect(stack.hasAttribute('data-native-chat-dock-animating')).toBe(false)
  expect(invalidate).toHaveBeenCalledTimes(1)

  // Transition events on keepMounted Collapse also pause and resume dock fit.
  const run = new Event('transitionrun', { bubbles: true })
  Object.defineProperty(run, 'propertyName', { value: 'grid-template-rows' })
  act(() => {
    queueCollapse.dispatchEvent(run)
  })
  expect(stack.hasAttribute('data-native-chat-dock-animating')).toBe(true)

  invalidate.mockClear()
  const end = new Event('transitionend', { bubbles: true })
  Object.defineProperty(end, 'propertyName', { value: 'grid-template-rows' })
  act(() => {
    queueCollapse.dispatchEvent(end)
  })
  expect(stack.hasAttribute('data-native-chat-dock-animating')).toBe(false)
  expect(invalidate).toHaveBeenCalledTimes(1)
})

it('clears dock-animating and invalidates fit via fallback timer when a row unmounts mid-animation', () => {
  vi.useFakeTimers()
  try {
    const invalidate = vi.fn()
    const renderStack = (showTasks: boolean) => (
      <div data-native-chat-root="">
        <NativeChatComposerTrayProvider>
          {showTasks ? (
            <NativeChatDockedTaskList messages={taskMessages} turnKeys={['turn-1']} />
          ) : null}
          <div data-native-chat-dock="">
            <NativeChatComposerTrayStack />
          </div>
        </NativeChatComposerTrayProvider>
      </div>
    )
    const { container, rerender } = render(renderStack(true))
    const dock = container.querySelector('[data-native-chat-dock]')!
    dock.addEventListener(NATIVE_CHAT_DOCK_INVALIDATE_EVENT, invalidate)

    const stack = container.querySelector<HTMLElement>('[data-native-chat-composer-tray-stack]')!
    fireEvent.click(screen.getByRole('button', { name: /Tasks/i }))
    const taskContent = stack.querySelector<HTMLElement>('[data-slot="collapsible-content"]')!

    act(() => {
      taskContent.dispatchEvent(new Event('animationstart', { bubbles: true }))
    })
    expect(stack.hasAttribute('data-native-chat-dock-animating')).toBe(true)

    // Unmount Tasks before animationend can fire.
    rerender(renderStack(false))
    expect(stack.hasAttribute('data-native-chat-dock-animating')).toBe(true)

    act(() => {
      vi.advanceTimersByTime(300)
    })
    expect(stack.hasAttribute('data-native-chat-dock-animating')).toBe(false)
    expect(invalidate).toHaveBeenCalledTimes(1)
  } finally {
    vi.useRealTimers()
  }
})

it('uses no invalid nested :has() selectors in native-chat-appearance.css', () => {
  const css = readFileSync(
    resolve(import.meta.dirname, '../../appearance/native-chat-appearance.css'),
    'utf8'
  )
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '')
  let nestedHas = false
  let i = 0
  while (i < stripped.length) {
    if (stripped.startsWith(':has(', i)) {
      let depth = 1
      i += 5
      while (i < stripped.length && depth > 0) {
        if (stripped.startsWith(':has(', i)) {
          nestedHas = true
          break
        }
        if (stripped[i] === '(') {
          depth += 1
        } else if (stripped[i] === ')') {
          depth -= 1
        }
        i += 1
      }
      if (nestedHas) {
        break
      }
    } else {
      i += 1
    }
  }
  expect(nestedHas).toBe(false)
})
