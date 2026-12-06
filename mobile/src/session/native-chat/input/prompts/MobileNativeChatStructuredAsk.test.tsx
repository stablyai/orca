import { createElement, type ReactElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { documentQueryClient } from '../../../../test-support/rpc-recording/react-mounting/hook-mount'
import { decodeAgentSessionQuestionAnswers } from '../../../../../../src/shared/agent-session/requests/prompts/agent-session-question-answer'
import type { AgentJournalQuestion } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import { MobileNativeChatStructuredAsk } from './MobileNativeChatStructuredAsk'

vi.mock('../../../../components/motion/css-transition', () => ({
  MotionView: 'MotionView',
  cssTransition: () => ({})
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))
vi.mock('../../../../platform/accessibility/use-reduced-motion', () => ({
  useReduceMotion: () => false,
  useReducedMotionEnabled: () => false
}))
vi.mock('../../../../components/motion/use-working-motion', () => ({
  useWorkingRingRotation: () => ({ ref: undefined, style: undefined })
}))
// Paper's in-button spinner draws a ring and an arc.
vi.mock('react-native-svg', () => ({ default: 'Svg', Svg: 'Svg', Circle: 'Circle', Path: 'Path' }))
vi.mock('react-native', async () => {
  const { createElement } = await import('react')
  // A host Pressable that calls its render-prop children, as react-native's does.
  const Pressable = ({ children, ...props }: { children?: unknown }) =>
    createElement(
      'Pressable',
      props,
      typeof children === 'function' ? children({ pressed: false }) : children
    )
  return {
    Pressable,
    Animated: { View: 'AnimatedView' },
    ActivityIndicator: 'ActivityIndicator',
    Keyboard: { dismiss: () => {} },
    ScrollView: 'ScrollView',
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
    Text: 'Text',
    TextInput: 'TextInput',
    View: 'View',
    Linking: { openURL: () => Promise.resolve() },
    Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios }
  }
})
vi.mock('lucide-react-native', () => ({
  Check: 'Check',
  ChevronDown: 'ChevronDown',
  MessageCircleQuestion: 'MessageCircleQuestion',
  X: 'X'
}))
// Leaves that load native modules; the question text renders as plain Text so steps can be read.
vi.mock('../../transcript/message-content/MobileNativeChatQuestionText', async () => {
  const React = await import('react')
  return {
    MobileNativeChatQuestionText: ({ content }: { content: string }) =>
      React.createElement('Text', null, content)
  }
})
vi.mock('../../../../components/composer-input/MessageBox', () => ({ MessageBox: 'MessageBox' }))
vi.mock('../session-options/MobileNativeChatOptionPreviewSheet', () => ({
  MobileNativeChatOptionPreviewSheet: 'OptionPreviewSheet'
}))

let tree: ReactTestRenderer
let queries: ReturnType<typeof documentQueryClient>

function createWithQueryClient(element: ReactElement): ReactTestRenderer {
  queries = documentQueryClient()
  return create(queries.wrap(element))
}

afterEach(async () => {
  act(() => tree.unmount())
  vi.useRealTimers()
  await queries.end()
})

const question = (n: number, skippable: boolean): AgentJournalQuestion => ({
  id: `q${n}`,
  question: `Question ${n}?`,
  multiSelect: false,
  options: [
    { id: `q${n}:a`, label: `${n} A` },
    { id: `q${n}:b`, label: `${n} B` }
  ],
  ...(skippable ? { skippable: true as const } : {})
})

const isHost = (node: { type: unknown }, name: string): boolean => node.type === name
const textOf = (node: ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(textOf).join('')
const shows = (text: string): boolean =>
  tree.root.findAll((node) => isHost(node, 'Text') && textOf(node) === text).length > 0
const footer = (label: string): ReactTestInstance =>
  tree.root.find(
    (node) =>
      isHost(node, 'Pressable') && node.findAll((n) => n.props.children === label).length > 0
  )

function pick(label: string): void {
  const row = tree.root.find((node) => node.props.label === label)
  act(() => row.props.onPress())
}

async function pressFooter(label: string): Promise<void> {
  await act(async () => footer(label).props.onPress())
}

it('selects single-choice options without auto-sending, allowing a changed pick before Send', async () => {
  vi.useFakeTimers()
  const onAnswer = vi.fn(async (_encoded: string) => true)
  act(() => {
    tree = createWithQueryClient(
      createElement(MobileNativeChatStructuredAsk, {
        questions: [question(1, false)],
        onAnswer
      })
    )
  })

  expect(footer('Send').props.disabled).toBe(true)
  pick('1 A')
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_000)
  })
  expect(onAnswer).not.toHaveBeenCalled()
  expect(footer('Send').props.disabled).toBe(false)

  pick('1 B')
  await pressFooter('Send')
  expect(onAnswer).toHaveBeenCalledTimes(1)
  expect(decodeAgentSessionQuestionAnswers(onAnswer.mock.calls[0]![0])).toEqual([
    { questionId: 'q1', optionIds: ['q1:b'] }
  ])
})

it('offers no Skip on a required question and takes Send back to it instead of sending', async () => {
  const onAnswer = vi.fn(async (_encoded: string) => true)
  act(() => {
    tree = createWithQueryClient(
      createElement(MobileNativeChatStructuredAsk, {
        questions: [question(1, true), question(2, false), question(3, true)],
        onAnswer
      })
    )
  })

  pick('1 B')
  expect(shows('Question 1?')).toBe(true)
  await pressFooter('Next')
  expect(shows('Question 2?')).toBe(true)
  expect(footer('Next').props.disabled).toBe(true)

  // Jumping past it by its step tab.
  const tab = tree.root.find(
    (node) =>
      isHost(node, 'Pressable') && node.findAll((n) => n.props.children === 'Step 3').length > 0
  )
  act(() => tab.props.onPress())
  // The last step says Next: its press returns to the required question rather than sending.
  await pressFooter('Next')
  expect(onAnswer).not.toHaveBeenCalled()
  expect(shows('Question 2?')).toBe(true)

  pick('2 A')
  await pressFooter('Next')
  expect(shows('Question 3?')).toBe(true)
  expect(footer('Send').props.disabled).toBe(false)
  await pressFooter('Send')
  expect(decodeAgentSessionQuestionAnswers(onAnswer.mock.calls[0]![0])).toEqual([
    { questionId: 'q1', optionIds: ['q1:b'] },
    { questionId: 'q2', optionIds: ['q2:a'] },
    { questionId: 'q3', optionIds: [] }
  ])
})

it('keeps Send idle on an unanswered required last question', async () => {
  act(() => {
    tree = createWithQueryClient(
      createElement(MobileNativeChatStructuredAsk, {
        questions: [question(1, true), question(2, false)],
        onAnswer: vi.fn(async () => true)
      })
    )
  })

  pick('1 B')
  await pressFooter('Next')
  expect(shows('Question 2?')).toBe(true)
  expect(footer('Send').props.disabled).toBe(true)
})

it('counts a picked choice with an empty label as an answer to a required question', async () => {
  const onAnswer = vi.fn(async (_encoded: string) => true)
  const emptyChoice = (n: number): AgentJournalQuestion => ({
    ...question(n, false),
    options: [
      { id: `q${n}:empty`, label: '' },
      { id: `q${n}:b`, label: `${n} B` }
    ]
  })
  act(() => {
    tree = createWithQueryClient(
      createElement(MobileNativeChatStructuredAsk, {
        questions: [question(1, true), emptyChoice(2), emptyChoice(3)],
        onAnswer
      })
    )
  })

  pick('1 B')
  await pressFooter('Next')
  pick('')
  await pressFooter('Next')
  expect(shows('Question 3?')).toBe(true)
  pick('')
  expect(onAnswer).not.toHaveBeenCalled()
  await pressFooter('Send')
  expect(decodeAgentSessionQuestionAnswers(onAnswer.mock.calls[0]![0])).toEqual([
    { questionId: 'q1', optionIds: ['q1:b'] },
    { questionId: 'q2', optionIds: ['q2:empty'] },
    { questionId: 'q3', optionIds: ['q3:empty'] }
  ])
})

it("keeps a single-select's choice tapped again, while multi-select still untoggles", async () => {
  const onAnswer = vi.fn(async (_encoded: string) => true)
  act(() => {
    tree = createWithQueryClient(
      createElement(MobileNativeChatStructuredAsk, {
        questions: [question(1, true), { ...question(2, true), multiSelect: true }],
        onAnswer
      })
    )
  })

  const step = (label: string): void => {
    const tab = tree.root.find(
      (node) =>
        isHost(node, 'Pressable') && node.findAll((n) => n.props.children === label).length > 0
    )
    act(() => tab.props.onPress())
  }
  pick('1 A')
  await pressFooter('Next')
  expect(shows('Question 2?')).toBe(true)
  step('Step 1')
  pick('1 A')
  step('Step 2')
  pick('2 A')
  pick('2 B')
  pick('2 A')
  await pressFooter('Send')
  expect(decodeAgentSessionQuestionAnswers(onAnswer.mock.calls[0]![0])).toEqual([
    { questionId: 'q1', optionIds: ['q1:a'] },
    { questionId: 'q2', optionIds: ['q2:b'] }
  ])
})
