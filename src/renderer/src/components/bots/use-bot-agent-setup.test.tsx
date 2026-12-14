// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { BotAgent } from '../../../../shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { useBotAgentSetup } from './use-bot-agent-setup'
import type { BotAgentMenu } from './use-bot-agent-choices'

const settled: Pick<BotAgentMenu, 'choices' | 'defaultAgent'> = {
  choices: ['claude', 'codex'],
  defaultAgent: 'codex'
}

it('preselects the host default agent unless an agent is handed in', () => {
  const preselected = renderHook(() => useBotAgentSetup(settled, LOCAL_EXECUTION_HOST_ID))
  expect(preselected.result.current.setup.agent).toBe('codex')
  const handed = renderHook(() =>
    useBotAgentSetup(settled, LOCAL_EXECUTION_HOST_ID, { agent: 'claude' })
  )
  expect(handed.result.current.setup.agent).toBe('claude')
  // Hand to bot from a workspace whose agents can't be bots keeps the host default.
  const handOver = renderHook(() => useBotAgentSetup(settled, LOCAL_EXECUTION_HOST_ID, undefined))
  expect(handOver.result.current.setup.agent).toBe('codex')
})

it('does not change the selection after load when the default agent is ready', () => {
  const seen: BotAgent[] = []
  const loading: Pick<BotAgentMenu, 'choices' | 'defaultAgent'> = {
    choices: [],
    defaultAgent: 'codex'
  }
  const hook = renderHook(
    ({ menu }) => {
      const result = useBotAgentSetup(menu, LOCAL_EXECUTION_HOST_ID)
      seen.push(result.setup.agent)
      return result
    },
    { initialProps: { menu: loading } }
  )
  hook.rerender({ menu: settled })
  expect(new Set(seen)).toEqual(new Set(['codex']))
  const handed = renderHook(
    ({ menu }) => useBotAgentSetup(menu, LOCAL_EXECUTION_HOST_ID, { agent: 'claude' }),
    {
      initialProps: { menu: loading }
    }
  )
  expect(handed.result.current.setup.agent).toBe('claude')
  handed.rerender({ menu: settled })
  expect(handed.result.current.setup.agent).toBe('claude')
})

it('starts a card’s Edit on its agent, or on the computer’s own with a hint when it can’t run it', () => {
  const asked = renderHook(() =>
    useBotAgentSetup(settled, LOCAL_EXECUTION_HOST_ID, { agent: 'claude' }, undefined, [
      'claude',
      'codex'
    ])
  )
  expect(asked.result.current.setup.agent).toBe('claude')
  expect(asked.result.current.initial).toBe('kept')
  // Asked for the computer's default: shown as that agent, not as Chat default.
  const askedDefault = renderHook(() =>
    useBotAgentSetup(settled, LOCAL_EXECUTION_HOST_ID, { agent: 'codex' }, undefined, [
      'claude',
      'codex'
    ])
  )
  expect(askedDefault.result.current.chatDefault.chosen).toBe(false)
  // Hand to bot's suggestion is no card's request: its default still reads as Chat default.
  const handed = renderHook(() =>
    useBotAgentSetup(settled, LOCAL_EXECUTION_HOST_ID, { agent: 'codex' })
  )
  expect(handed.result.current.chatDefault.chosen).toBe(true)
  // Grok is offered only to install first: never picked for the owner, and the swap is said.
  const installFirst: Pick<BotAgentMenu, 'choices' | 'defaultAgent'> = {
    choices: ['claude', 'codex', 'grok'],
    defaultAgent: 'codex'
  }
  const swapped = renderHook(() =>
    useBotAgentSetup(installFirst, LOCAL_EXECUTION_HOST_ID, { agent: 'grok' }, undefined, [
      'claude',
      'codex'
    ])
  )
  expect(swapped.result.current.setup.agent).toBe('codex')
  expect(swapped.result.current.initial).toBe('swapped')
})

it('marks any agent pick dirty, until reset, so leaving confirms the discard', () => {
  const { result } = renderHook(() => useBotAgentSetup(settled, LOCAL_EXECUTION_HOST_ID))
  expect(result.current.dirty).toBe(false)
  act(() => result.current.setSetup({ agent: 'claude' }))
  expect(result.current.dirty).toBe(true)
  act(() => result.current.reset())
  expect(result.current.dirty).toBe(false)
  act(() => result.current.chatDefault.onChoose())
  expect(result.current.dirty).toBe(true)
})

it('requires a fresh Gateway selection after leaving and returning to a host', () => {
  const menu: Pick<BotAgentMenu, 'choices' | 'defaultAgent'> = {
    choices: ['openclaw'],
    defaultAgent: 'openclaw'
  }
  const initialProps: { hostId: ExecutionHostId } = { hostId: LOCAL_EXECUTION_HOST_ID }
  const { result, rerender } = renderHook(
    ({ hostId }: { hostId: ExecutionHostId }) =>
      useBotAgentSetup(menu, hostId, { agent: 'openclaw', gatewayAgent: 'from-card' }),
    { initialProps }
  )
  expect(result.current.setup.gatewayAgent).toBeUndefined()
  act(() => result.current.setSetup({ agent: 'openclaw', gatewayAgent: 'main' }))
  expect(result.current.setup.gatewayAgent).toBe('main')
  rerender({ hostId: 'runtime:other' })
  expect(result.current.setup.gatewayAgent).toBeUndefined()
  rerender({ hostId: LOCAL_EXECUTION_HOST_ID })
  expect(result.current.setup.gatewayAgent).toBeUndefined()
})
