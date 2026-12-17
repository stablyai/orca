import { expect, it } from 'vitest'
import type {
  AvailableCommand,
  InitializeResponse,
  SessionConfigOption
} from '../generated/acp-protocol.generated'
import { buildAcpOptionsMenu } from '../options/acp-model-menu'
import { resolveAcpOptionWrite } from '../options/acp-option-write-resolution'
import { OMP_ACP_DIALECT } from './omp-dialect'
import {
  getHostClaimedNativeChatCommands,
  getNativeChatAgentProfile,
  getTextDrivenNativeChatCommands
} from '../../../shared/native-chat/input/commands/native-chat-agent-profiles'
import { getAgentSlashCommands } from '../../../shared/native-chat/input/commands/native-chat-slash-commands'

const info = (meta?: Record<string, unknown>, title?: string) => ({
  sessionId: 'ses_1',
  update: {
    sessionUpdate: 'session_info_update',
    ...(title ? { title } : {}),
    ...(meta ? { _meta: meta } : {})
  }
})

const goal = (status: string, overrides: Record<string, unknown> = {}) => ({
  'omp/goal': {
    id: 'g1',
    objective: '  Ship the release ',
    status,
    tokenBudget: 50000,
    tokensUsed: 1200,
    timeUsedSeconds: 42,
    createdAt: 1,
    updatedAt: 2,
    ...overrides
  }
})

const reported = (params: unknown) => {
  const mapped = OMP_ACP_DIALECT.notification?.('session/update', params, 0)
  return mapped?.disposition === 'map' ? mapped.threadGoal : undefined
}

it('maps OMP goal updates and their clear states', () => {
  expect(reported(info(goal('active')))).toEqual({
    goal: {
      id: 'g1',
      objective: 'Ship the release',
      status: 'active',
      tokenBudget: 50000,
      tokensUsed: 1200,
      timeUsedSeconds: 42
    }
  })
  expect(reported(info(goal('paused')))).toMatchObject({ goal: { status: 'paused' } })
  expect(reported(info(goal('budget-limited')))).toMatchObject({
    goal: { status: 'budgetLimited' }
  })
  expect(reported(info(goal('complete')))).toMatchObject({ goal: { status: 'complete' } })
  expect(reported(info(goal('dropped')))).toEqual({ goal: null })
  expect(reported(info({ 'omp/goal': null }))).toEqual({ goal: null })
})

it('ignores OMP info updates without a readable goal', () => {
  expect(reported(info())).toBeUndefined()
  expect(reported(info({}, 'Title'))).toBeUndefined()
  expect(reported(info(goal('unknown')))).toBeUndefined()
  expect(reported(info(goal('constructor')))).toBeUndefined()
  expect(reported(info(goal('toString')))).toBeUndefined()
  expect(reported(info(goal('__proto__')))).toBeUndefined()
  expect(reported(info(goal('active', { objective: '   ' })))).toBeUndefined()
  expect(
    OMP_ACP_DIALECT.notification?.(
      'session/update',
      {
        sessionId: 'ses_1',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } }
      },
      0
    )
  ).toBeUndefined()
})

it('treats OMP /goal as its built-in text-driven command', () => {
  const initialized: InitializeResponse = { protocolVersion: 1 }
  const goalCommand: AvailableCommand = { name: 'goal', description: 'Set or view the goal' }
  const planCommand: AvailableCommand = { name: 'plan', description: 'Plan' }
  const isBuiltin = OMP_ACP_DIALECT.builtinCommands!(initialized)
  expect(isBuiltin(goalCommand, [goalCommand, planCommand])).toBe(true)
  expect(isBuiltin(planCommand, [goalCommand, planCommand])).toBe(false)
  expect(getAgentSlashCommands('omp')).toContainEqual(
    expect.objectContaining({ name: 'goal', builtin: true })
  )
  const profile = getNativeChatAgentProfile('omp')
  expect(profile?.textDrivenCommands).toContain('goal')
  expect(profile?.resumesOwnGoal).toBe(true)
  expect(getTextDrivenNativeChatCommands('omp').map((command) => command.name)).toContain('goal')
  expect(getHostClaimedNativeChatCommands('omp').map((command) => command.name)).not.toContain(
    'goal'
  )
})

it('maps OMP plan mode to the ACP mode config option', () => {
  const modeOption: SessionConfigOption = {
    id: 'mode',
    name: 'Mode',
    category: 'mode',
    type: 'select',
    currentValue: 'default',
    options: [
      { value: 'default', name: 'Default' },
      { value: 'plan', name: 'Plan' }
    ]
  }
  expect(
    resolveAcpOptionWrite(OMP_ACP_DIALECT, [modeOption], null, 'interactionMode', 'plan')
  ).toEqual({ method: 'config', configId: 'mode', value: 'plan' })
  expect(
    resolveAcpOptionWrite(OMP_ACP_DIALECT, [modeOption], null, 'interactionMode', 'default')
  ).toEqual({ method: 'config', configId: 'mode', value: 'default' })
})

it('exposes Build/Plan only while the OMP mode select advertises both choices', () => {
  const modeOption = (
    options: { value: string; name: string }[],
    currentValue = 'default'
  ): SessionConfigOption => ({
    id: 'mode',
    name: 'Mode',
    category: 'mode',
    type: 'select',
    currentValue,
    options
  })
  const both = modeOption(
    [
      { value: 'default', name: 'Default' },
      { value: 'plan', name: 'Plan' }
    ],
    'plan'
  )
  expect(buildAcpOptionsMenu(OMP_ACP_DIALECT, [both], null, 'unknown').current).toMatchObject({
    interactionMode: 'plan'
  })
  const defaultOnly = modeOption([{ value: 'default', name: 'Default' }])
  expect(
    buildAcpOptionsMenu(OMP_ACP_DIALECT, [defaultOnly], null, 'unknown').current.interactionMode
  ).toBeUndefined()
  const withThird = modeOption(
    [
      { value: 'default', name: 'Default' },
      { value: 'plan', name: 'Plan' },
      { value: 'goal', name: 'Goal' }
    ],
    'goal'
  )
  expect(
    buildAcpOptionsMenu(OMP_ACP_DIALECT, [withThird], null, 'unknown').current.interactionMode
  ).toBeUndefined()
  expect(
    buildAcpOptionsMenu(OMP_ACP_DIALECT, [], null, 'unknown').current.interactionMode
  ).toBeUndefined()
  expect(
    resolveAcpOptionWrite(OMP_ACP_DIALECT, [defaultOnly], null, 'interactionMode', 'plan')
  ).toBeNull()
})
