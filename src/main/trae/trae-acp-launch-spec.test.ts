import { homedir } from 'node:os'
import { join } from 'node:path'
import { assert, expect, it, onTestFinished } from 'vitest'
import { checkAgentLaunchModelPreferences } from '#shared/agent-launch/choices/agent-launch-model-preferences'
import { seatOptionsAfterLaunchEdit } from '#shared/bots/chats/bot-launch'
import { acpLaunchInstructions } from '../acp/launch/acp-instructions'
import { acpSessionOpenFields } from '../acp/launch/acp-session-meta'
import { acpInstructionsLaunchFields } from '../acp/launch/acp-visuals-instructions'
import {
  applyAcpSessionOption,
  assertAcpInteractionMode,
  needsAcpInteractionMode
} from '../acp/options/acp-session-option-write'
import { AcpStructuredOptions } from '../acp/options/acp-structured-options'
import { AcpScriptedAgent } from '../acp/process/testing/acp-scripted-agent.test-support'
import { AcpSessionRuntime } from '../acp/protocol/acp-session-runtime'
import type { AcpStructuredSession } from '../acp/session/acp-structured-session-contract'
import { AcpTimelineTranslator } from '../acp/timeline/acp-timeline-translator'
import { applyAcpMessageOptions } from '../acp/turns/acp-message-execution-options'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import { pickAgentSessionOption } from '../runtime/agent-session/records/agent-session-record-options'
import { TRAE_LAUNCH_SPEC as spec } from './trae-acp-launch-spec'
import { parseTraeModelListing } from './trae-model-listing'

it('keeps the original config and session directories after a change of account', async () => {
  const root = join(homedir(), 'work')
  const home = await spec.account.resolve({
    stateDirectory: homedir(),
    launchEnv: { TRAE_HOME: root }
  })
  expect(spec.account.environment(home, { TRAE_HOME: homedir(), TRAECLI_HOME: homedir() })).toEqual(
    { TRAE_HOME: root, TRAECLI_HOME: join(root, 'cli') }
  )
  for (const flag of ['--profile=other', '-pother', '-c', '--config', '--yolo']) {
    expect(spec.commandSettingArgs?.(['wrapper.js', flag, 'other'])).toEqual(['wrapper.js'])
  }
})

function session() {
  const agent = new AcpScriptedAgent()
  const connection = new AcpSessionRuntime(agent.stdout, agent.stdin, spec.dialect)
  onTestFinished(() => {
    connection.close()
    agent.close()
  })
  agent.on('initialize', (frame) =>
    agent.reply(frame, {
      protocolVersion: 1,
      agentCapabilities: {
        sessionCapabilities: { systemPrompt: {}, resume: {} },
        mcpCapabilities: { http: true }
      }
    })
  )
  return { agent, connection, options: new AcpStructuredOptions(spec.dialect), spec }
}

it('appends assistant instructions only on creation and passes both MCP transports', async () => {
  const { agent, connection } = session()
  const cwd = homedir()
  const instructions = await acpLaunchInstructions(spec, cwd, {
    cwd,
    sessionId: 'chat',
    env: {},
    text: 'Keep the README'
  })
  const launch = { spec, ...acpInstructionsLaunchFields(instructions) }
  expect(launch.takesSessionMeta?.({ protocolVersion: 1 })).toBe(false)
  expect(launch.takesSessionMeta?.(await connection.initialize())).toBe(true)
  const servers = [
    { type: 'http' as const, name: 'http', url: 'http://localhost/mcp', headers: [] },
    { name: 'local', command: 'node', args: ['tool.js'], env: [] }
  ]
  agent.on('session/new', (frame) => agent.reply(frame, { sessionId: 's' }))
  await connection.start({
    cwd,
    mcpServers: servers,
    ...acpSessionOpenFields(launch, undefined, false, false)
  })
  expect(agent.frames.find((f) => f.method === 'session/new')?.params).toEqual({
    cwd,
    mcpServers: servers,
    systemPrompt: { mode: 'append', content: [{ type: 'text', text: 'Keep the README' }] }
  })
  const reopened = session()
  reopened.agent.on('session/resume', (frame) => reopened.agent.reply(frame, {}))
  const result = await reopened.connection.start({
    cwd,
    mcpServers: servers,
    sessionId: 's',
    resumePreference: spec.resumePreference,
    ...acpSessionOpenFields(launch, undefined, false, true)
  })
  expect(result.kind).toBe('resume')
  expect(reopened.agent.frames.at(-1)?.params).toEqual({ cwd, sessionId: 's', mcpServers: servers })
  expect(acpSessionOpenFields(launch, undefined, true, false)).toEqual({})
})

function choice(id: string, category: string, currentValue: string, values: string[]) {
  return {
    id,
    name: id,
    category,
    type: 'select' as const,
    currentValue,
    options: values.map((value) => ({ value, name: value }))
  }
}

it('reapplies Plan after a permission change and refuses an unconfirmed Plan', async () => {
  const chat = session()
  const { agent, connection, options } = chat
  const config = (permission: string, mode: string) => [
    choice('mode', 'mode', permission, ['default', 'auto', 'bypass_permissions', 'plan']),
    choice('collaboration_mode', 'collaboration_mode', mode, ['default', 'plan'])
  ]
  agent.on('session/new', (f) =>
    agent.reply(f, { sessionId: 's', configOptions: config('auto', 'default') })
  )
  options.adoptSession((await connection.start({ cwd: homedir(), mcpServers: [] })).response)
  const plan = () =>
    applyAcpSessionOption(
      chat,
      { key: 'interactionMode', value: 'plan' },
      { agent: 'trae', timeoutMs: 1000 }
    )
  agent.on('session/set_config_option', (f) =>
    agent.reply(f, { configOptions: config('auto', 'plan') })
  )
  await plan()
  expect(agent.frames.at(-1)?.params).toMatchObject({
    configId: 'collaboration_mode',
    value: 'plan'
  })
  expect(options.reportedPermissionMode(spec.permissionModeConfig?.values)).toBe('auto')
  expect(needsAcpInteractionMode(options, 'plan')).toBe(false)
  options.adoptConfigOptions(config('bypass_permissions', 'default'))
  expect(() => assertAcpInteractionMode(options, 'plan')).toThrow('changed before sending')
  expect(options.reportedPermissionMode(spec.permissionModeConfig?.values)).toBe('full-access')
  agent.on('session/set_config_option', (f) =>
    agent.reply(f, { configOptions: config('bypass_permissions', 'default') })
  )
  await expect(plan()).rejects.toThrow('could not be confirmed')
  options.adoptConfigOptions(config('plan', 'plan'))
  expect(options.reportedPermissionMode(spec.permissionModeConfig?.values)).toBeNull()
  options.adoptConfigOptions(config('auto', 'default').slice(0, 1))
  await expect(plan()).rejects.toThrow('offers no session option')
})

it('lists each usable model once and leaves efforts unknown until the live selector arrives', () => {
  expect(
    parseTraeModelListing(
      '[{"name":" trae-model-a ","description":" Fast ","extra":true},null,{},{"name":" "},{"name":"trae-model-a"},{"name":"trae-model-b","description":null}]'
    )
  ).toEqual([
    {
      id: 'trae-model-a',
      label: 'trae-model-a',
      description: 'Fast',
      isDefault: false,
      efforts: [],
      effortsKnown: false
    },
    {
      id: 'trae-model-b',
      label: 'trae-model-b',
      isDefault: false,
      efforts: [],
      effortsKnown: false
    }
  ])
  expect(parseTraeModelListing('{')).toEqual([])
  expect(parseTraeModelListing('{}')).toEqual([])
})

it('uses the model selector over legacy IDs and sends effort only when the new model offers it', async () => {
  const chat = session()
  const { agent, connection, options } = chat
  const model = (name: string) => choice('model', 'model', name, ['A', 'B'])
  const effort = (value: string) =>
    choice('reasoning_effort', 'thought_level', value, ['low', 'high'])
  agent.on('session/new', (f) =>
    agent.reply(f, {
      sessionId: 's',
      configOptions: [model('A')],
      models: {
        currentModelId: 'trae-model-a',
        availableModels: [{ modelId: 'trae-model-b/high', name: 'B (High)' }]
      }
    })
  )
  options.adoptSession((await connection.start({ cwd: homedir(), mcpServers: [] })).response)
  expect(options.read().models.map((m) => m.id)).toEqual(['A', 'B'])
  const replies = [[model('B'), effort('high')], [model('B'), effort('low')], [model('A')]]
  agent.on('session/set_config_option', (f) => agent.reply(f, { configOptions: replies.shift() }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: option application reads only spec and options
  const active = { spec, options } as AcpStructuredSession
  const send = (name: string) =>
    applyAcpMessageOptions(
      active,
      { model: name, effort: 'low' },
      (key, value) =>
        applyAcpSessionOption(chat, { key, value }, { agent: 'trae', timeoutMs: 1000 }),
      () => true
    )
  await send('B')
  expect(options.reported()).toEqual({ model: 'B', effort: 'low' })
  await send('A')
  expect(options.reported()).toEqual({ model: 'A' })
  expect(
    agent.frames.filter((f) => f.method === 'session/set_config_option').map((f) => f.params)
  ).toEqual([
    { sessionId: 's', configId: 'model', value: 'B' },
    { sessionId: 's', configId: 'reasoning_effort', value: 'low' },
    { sessionId: 's', configId: 'model', value: 'A' }
  ])
})

it('keeps a chat effort but drops an inherited seat effort when its model changes', () => {
  const options = { model: 'A', effort: 'low' }
  expect(checkAgentLaunchModelPreferences({ agent: 'trae', ...options })).toEqual({
    preferences: options
  })
  const record = agentSessionRecordFixture({ sessionId: 's', provider: 'trae', options })
  expect(
    pickAgentSessionOption(record, {
      sessionId: 's',
      fence: record.lease.runtimeFence,
      key: 'model',
      value: 'B',
      models: undefined,
      now: 1
    }).options
  ).toEqual({ model: 'B', effort: 'low' })
  expect(seatOptionsAfterLaunchEdit('trae', { model: 'B' }, options, ['effort'])).toEqual({
    model: 'B'
  })
})

it('keeps repeated message IDs distinct after the agent restarts', () => {
  const reply = (id: string) => {
    const translator = new AcpTimelineTranslator({ sessionId: 's', dialect: spec.dialect })
    translator.openPrompt(id, 1)
    const events = translator.notification(
      'session/update',
      {
        sessionId: 's',
        update: {
          sessionUpdate: 'agent_message_chunk',
          messageId: 'msg_0',
          content: { type: 'text', text: 'Hello' }
        }
      },
      2
    )
    const delta = events.find((event) => event.type === 'text.delta')
    assert(delta)
    return delta.item
  }
  expect(reply('first')).not.toEqual(reply('second'))
})

it('shows the tracked file on an approval and returns the original decline option', () => {
  const translator = new AcpTimelineTranslator({ sessionId: 's', dialect: spec.dialect })
  translator.openPrompt('p', 1)
  const toolCall = { toolCallId: 'edit', title: 'Editing files', kind: 'edit' }
  translator.notification(
    'session/update',
    {
      sessionId: 's',
      update: {
        ...toolCall,
        sessionUpdate: 'tool_call',
        status: 'in_progress',
        content: [{ type: 'diff', path: '/shared/example.txt', oldText: 'a', newText: 'b' }]
      }
    },
    2
  )
  const ask = translator.request(
    'session/request_permission',
    {
      sessionId: 's',
      toolCall: { ...toolCall, status: 'pending', rawInput: { reason: null } },
      options: [{ optionId: 'abort', kind: 'reject_once', name: 'No, provide feedback' }]
    },
    1
  ).presentation
  assert(ask?.body.kind === 'approval')
  expect(ask.body.detail).toContain('/shared/example.txt')
  expect(ask.reply({ kind: 'option', optionId: 'abort' })).toEqual({
    outcome: { outcome: 'selected', optionId: 'abort' }
  })
})

it('shows the file from the edit request when the running call has no input', () => {
  const translator = new AcpTimelineTranslator({ sessionId: 's', dialect: spec.dialect })
  translator.openPrompt('p', 1)
  const toolCall = { toolCallId: 'edit', title: 'Editing files', kind: 'edit' }
  translator.notification(
    'session/update',
    { sessionId: 's', update: { ...toolCall, sessionUpdate: 'tool_call', status: 'in_progress' } },
    2
  )
  const ask = translator.request(
    'session/request_permission',
    {
      sessionId: 's',
      toolCall: { ...toolCall, rawInput: { files: ['/shared/example.txt'] } },
      options: [{ optionId: 'abort', kind: 'reject_once', name: 'Decline' }]
    },
    1
  ).presentation
  assert(ask?.body.kind === 'approval')
  expect(ask.body.detail).toContain('/shared/example.txt')
})

it('shows the proposed plan and keeps the choice to stay in Plan distinct from implementation', () => {
  const translator = new AcpTimelineTranslator({ sessionId: 's', dialect: spec.dialect })
  translator.openPrompt('p', 1)
  const ask = translator.request(
    'session/request_permission',
    {
      sessionId: 's',
      toolCall: {
        toolCallId: 'plan',
        title: 'Implement this plan?',
        rawInput: { proposed_plan: 'Update README' }
      },
      options: [
        { optionId: 'implement', name: 'Implement', kind: 'allow_once' },
        { optionId: 'stay-in-plan-mode', name: 'Stay in Plan', kind: 'reject_once' }
      ]
    },
    1
  ).presentation
  expect(ask?.body).toMatchObject({
    kind: 'approval',
    subject: { kind: 'plan', text: 'Update README' }
  })
  expect(ask?.reply({ kind: 'option', optionId: 'stay-in-plan-mode' })).toEqual({
    outcome: { outcome: 'selected', optionId: 'stay-in-plan-mode' }
  })
})

it('distinguishes session IDs from a resume picker or a title search', () => {
  const parse = spec.sessionHistory.parseResumeArgs
  const id = '12345678-1234-7123-8123-123456789abc'
  expect(parse(['resume', id])).toEqual({ target: id })
  expect(parse([`--resume=${id}`])).toEqual({ target: id })
  expect(parse(['resume'])).toEqual({ target: null, opensPicker: true })
  expect(parse(['resume', '--last'])).toEqual({ target: null })
  expect(parse(['resume', 'a title'])).toEqual({ target: null })
})

it('keeps the plan text when an approval is tagged as an edit', () => {
  const translator = new AcpTimelineTranslator({ sessionId: 's', dialect: spec.dialect })
  translator.openPrompt('p', 1)
  const ask = translator.request(
    'session/request_permission',
    {
      sessionId: 's',
      toolCall: { toolCallId: 'plan', kind: 'edit', rawInput: { proposed_plan: 'Update README' } },
      options: [{ optionId: 'implement', name: 'Implement', kind: 'allow_once' }]
    },
    1
  ).presentation
  expect(ask?.body).toMatchObject({ kind: 'approval', detail: 'Update README' })
})
