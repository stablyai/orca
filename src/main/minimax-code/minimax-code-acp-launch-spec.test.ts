import { homedir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { checkAgentLaunchModelPreferences } from '#shared/agent-launch/choices/agent-launch-model-preferences'
import { seatOptionsAfterLaunchEdit } from '#shared/bots/chats/bot-launch'
import type { AgentSessionExecutionOptions } from '#shared/agent-session/options/protocol/agent-session-execution-options'
import { AcpScriptedAgent } from '../acp/process/testing/acp-scripted-agent.test-support'
import { AcpSessionRuntime } from '../acp/protocol/acp-session-runtime'
import {
  adoptSentAcpMode,
  applyAcpSessionOption,
  needsAcpInteractionMode
} from '../acp/options/acp-session-option-write'
import { waitForAcpInteractionMode } from '../acp/session/acp-dispatch-gates'
import { AcpStructuredOptions } from '../acp/options/acp-structured-options'
import type { AcpStructuredSession } from '../acp/session/acp-structured-session-contract'
import { acpPermissionPresentation } from '../acp/requests/acp-timeline-requests'
import { applyAcpMessageOptions } from '../acp/turns/acp-message-execution-options'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import { pickAgentSessionOption } from '../runtime/agent-session/records/agent-session-record-options'
import { MINIMAX_CODE_LAUNCH_SPEC } from './minimax-code-acp-launch-spec'

it('pins the selected MiniMax Code profile across sign-in and later launches', async () => {
  const { account } = MINIMAX_CODE_LAUNCH_SPEC
  const home = join(homedir(), 'host')
  const resolve = (args: string[], directory = '', legacy = '') =>
    account.resolve({
      stateDirectory: home,
      launchEnv: {
        HOME: home,
        USERPROFILE: home,
        MINIMAX_DATA_DIR: directory,
        MAVIS_DATA_DIR: legacy,
        MINIMAX_PROFILE: 'personal'
      },
      launchArgs: () => args
    })
  const work = await resolve(['--profile', 'work'])
  const switched = { MINIMAX_DATA_DIR: join(home, 'other') }
  expect(
    account.environment(work, { ...switched, MAVIS_DATA_DIR: home, MINIMAX_PROFILE: 'personal' })
  ).toEqual({
    MINIMAX_DATA_DIR: join(home, '.minimax-work'),
    MAVIS_DATA_DIR: join(home, '.minimax-work'),
    MINIMAX_PROFILE: ''
  })
  expect(
    MINIMAX_CODE_LAUNCH_SPEC.commandSettingArgs?.([
      'cli.js',
      '--profile',
      'personal',
      '--config=/other/config.yaml',
      '--ptc'
    ])
  ).toEqual(['cli.js', '--ptc'])
  expect(await resolve(['--profile=default'])).toMatchObject({ path: join(home, '.minimax') })
  expect(await resolve([])).toMatchObject({ path: join(home, '.minimax-personal') })
  const args = ['--profile=work']
  const primary = join(home, 'primary')
  const legacy = join(home, 'legacy')
  expect(await resolve(args, '', legacy)).toMatchObject({ path: legacy })
  expect(await resolve(args, primary, legacy)).toMatchObject({ path: primary })
  await expect(resolve(['--profile=../../other'])).rejects.toThrow()
  await expect(resolve(args, 'relative')).rejects.toThrow()
})

it('keeps the picked MiniMax effort across a model switch, but not on a group seat of another model', () => {
  const options = { model: 'custom', effort: 'light', interactionMode: 'plan' }
  const record = agentSessionRecordFixture({ sessionId: 's1', provider: 'minimax-code', options })
  const pick = (value: string) =>
    pickAgentSessionOption(record, {
      sessionId: record.sessionId,
      fence: record.lease.runtimeFence,
      key: 'model',
      value,
      models: undefined,
      now: 1
    }).options
  expect(pick('basic')).toEqual({ ...options, model: 'basic' })
  expect(
    seatOptionsAfterLaunchEdit('minimax-code', { model: 'basic' }, options, ['effort'])
  ).toEqual({ model: 'basic' })
})

it('lists efforts per model and leaves out a level the selected model lacks', async () => {
  const spec = MINIMAX_CODE_LAUNCH_SPEC
  const options = new AcpStructuredOptions(spec.dialect)
  const model = (id: string, effortOptions?: string[]) => ({
    modelId: id,
    name: id,
    _meta: { 'minimax-code/model': { thinking: { effortOptions } } }
  })
  options.adoptSession({
    models: {
      currentModelId: 'basic',
      availableModels: [model('basic'), model('custom', ['light'])]
    }
  })
  expect(options.read().models.map((item) => item.efforts)).toEqual([
    [],
    [{ value: 'light', label: 'Light' }]
  ])
  const pick = { model: 'custom', effort: 'light' }
  expect(checkAgentLaunchModelPreferences({ agent: 'minimax-code', ...pick })).toEqual({
    preferences: pick
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: option application reads only spec and options
  const session = { spec, options } as AcpStructuredSession
  const written: string[] = []
  await applyAcpMessageOptions(
    session,
    { effort: 'light' },
    async (key) => written.push(key),
    () => true
  )
  expect(written).toEqual([])
})

it('names what an mcode answer covers and leaves its question answers alone', () => {
  const labels = (kind: string, optionId: string, name: string) => {
    const { body } = acpPermissionPresentation(
      {
        sessionId: 's1',
        toolCall: { toolCallId: 'c1', title: 'Request', kind },
        options: [{ optionId, name, kind: 'allow_once' }]
      },
      undefined,
      undefined,
      MINIMAX_CODE_LAUNCH_SPEC.dialect
    )
    return body.kind === 'approval' ? body.options.map((option) => option.label) : []
  }
  expect(labels('edit', 'allow-once', 'Allow once')).toEqual(['Allow edits in this folder'])
  expect(labels('edit', 'deny', 'Deny')).toEqual(['Deny edits in this folder'])
  expect(labels('execute', 'allow-once', 'Allow once')).toEqual(['Allow similar in this chat'])
  expect(labels('read', 'deny', 'Deny')).toEqual(['Deny similar in this chat'])
  expect(labels('edit', 'allow-always', 'Always allow')).toEqual(['Always allow similar'])
  expect(labels('other', 'questionnaire:q1:a', 'Blue')).toEqual(['Blue'])
})

it('names the real file or command behind the wrapper in a question', () => {
  const ask = (toolCall: object) =>
    MINIMAX_CODE_LAUNCH_SPEC.dialect.request?.('session/request_permission', {
      sessionId: 's1',
      toolCall: { toolCallId: 'c1', status: 'pending', ...toolCall },
      options: [{ optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' }]
    })?.body
  // Shapes recorded from mcode 0.9.2; the title is only the model's own words.
  expect(
    ask({
      title: 'PTC: Tidy up',
      name: 'edit',
      kind: 'edit',
      rawInput: { file_path: '/shared/eslint.config.js', old_string: 'off', new_string: 'warn' }
    })
  ).toMatchObject({
    title: 'Allow Edit?',
    toolName: 'Edit',
    description: '/shared/eslint.config.js\nTidy up',
    options: [{ label: 'Allow edits in this folder' }]
  })
  const command = { command: 'curl -sS http://localhost:3000/health' }
  const curl = ask({ title: 'PTC: Look around', name: 'bash', kind: 'execute', rawInput: command })
  expect(curl).toMatchObject({ title: 'Allow bash?', description: 'Look around' })
  expect(curl?.kind === 'approval' && JSON.parse(curl.detail ?? '')).toEqual(command)
  expect(ask({ title: 'PTC: Tidy up' })).toMatchObject({ title: 'Tidy up' })
  expect(ask({ title: 'Which color?', kind: 'other' })).toMatchObject({ title: 'Which color?' })
})

function miniMaxSession() {
  const agent = new AcpScriptedAgent()
  const connection = new AcpSessionRuntime(
    agent.stdout,
    agent.stdin,
    MINIMAX_CODE_LAUNCH_SPEC.dialect
  )
  onTestFinished(() => {
    connection.close()
    agent.close()
  })
  agent.on('initialize', (frame) => agent.reply(frame, { protocolVersion: 1 }))
  return { agent, connection }
}

it('waits for the requested mode before steering and leaves permissions alone', async () => {
  const spec = MINIMAX_CODE_LAUNCH_SPEC
  const { agent, connection } = miniMaxSession()
  agent.on('session/new', (frame) =>
    agent.reply(frame, {
      sessionId: 's1',
      modes: {
        currentModeId: 'default',
        availableModes: [
          { id: 'default', name: 'Default' },
          { id: 'plan', name: 'Plan' }
        ]
      },
      configOptions: [
        {
          id: 'permissionMode',
          category: '_permission',
          type: 'select',
          name: 'Permissions',
          currentValue: 'auto',
          options: [{ value: 'auto', name: 'Auto' }]
        }
      ]
    })
  )
  agent.on('session/set_mode', (frame) =>
    agent.reply(frame, { _meta: { 'minimax-code/transition': 'next_prompt' } })
  )
  const options = new AcpStructuredOptions(spec.dialect)
  options.adoptSession((await connection.start({ cwd: homedir(), mcpServers: [] })).response)
  const setOption = (key: string, value: string) =>
    applyAcpSessionOption(
      { spec, options, connection },
      { key, value },
      { agent: spec.agent, timeoutMs: 1000 }
    )
  const idle = Promise.withResolvers<void>()
  const turns = {
    running: true,
    withdrawalEpoch: 0,
    withdrawnSince: (epoch: number) =>
      epoch === turns.withdrawalEpoch ? null : ('stopped' as const),
    whenIdle: () => idle.promise
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: option application reads only spec and options
  const session = { spec, options } as AcpStructuredSession
  const prepare = (requested?: AgentSessionExecutionOptions) =>
    applyAcpMessageOptions(session, requested, setOption, () => true)
  const submit = async (interactionMode: 'plan' | 'default', liveTurnId?: string) => {
    await waitForAcpInteractionMode(options, turns, {
      liveTurnId,
      executionOptions: { interactionMode }
    })
    await prepare({ interactionMode })
  }
  await expect(submit('plan', 'active')).rejects.toMatchObject({ outcome: { state: 'rejected' } })
  const withdrawn = submit('plan')
  turns.withdrawalEpoch++
  turns.running = false
  idle.resolve()
  await expect(withdrawn).rejects.toMatchObject({ outcome: { state: 'rejected' } })
  expect(agent.frames.some((frame) => frame.method === 'session/set_mode')).toBe(false)
  // Withdrawing after the mode reply but before the prompt must not switch a plain follow-up.
  await submit('plan')
  await prepare()
  expect(needsAcpInteractionMode(options, 'default')).toBe(false)
  await submit('plan')
  expect(needsAcpInteractionMode(options, 'plan')).toBe(true)
  // The prompt is out, but the agent has not reported Plan yet. Send all joins that turn.
  adoptSentAcpMode(options)
  turns.running = true
  await submit('plan', 'active')
  await expect(submit('default', 'active')).rejects.toMatchObject({
    outcome: { state: 'rejected' }
  })
  turns.running = false
  await submit('default')
  expect(needsAcpInteractionMode(options, 'default')).toBe(true)
  options.adoptCurrentMode('default')
  expect(needsAcpInteractionMode(options, 'default')).toBe(false)
  expect(options.reportedPermissionMode(spec.permissionModeConfig?.values)).toBe('auto')
  options.adoptSession({})
  await expect(setOption('interactionMode', 'plan')).rejects.toThrow('offers no session option')
})

it('does not retry an unconfirmed steer or strip attachments to steer text', async () => {
  const { agent, connection } = miniMaxSession()
  const steering = MINIMAX_CODE_LAUNCH_SPEC.dialect.sessionSteering
  if (!steering || !('supported' in steering)) {
    throw new Error('MiniMax Code announces steering at initialization')
  }
  const method = 'mcode/session/steer'
  agent.on('session/new', (frame) => agent.reply(frame, { sessionId: 's1' }))
  agent.on(method, (frame) => agent.reply(frame, { mode: 'steered' }))
  await connection.start({ cwd: homedir(), mcpServers: [] })
  expect(steering.supported(await connection.initialize())).toBe(false)
  expect(
    steering.supported({
      protocolVersion: 1,
      _meta: { 'minimax-code/extensions': { methods: [method] } }
    })
  ).toBe(true)
  const send = {
    prompt: [{ type: 'text' as const, text: 'Keep the README' }],
    clientMessageId: 'msg1'
  }
  await expect(
    steering.steer(connection, 's1', {
      ...send,
      prompt: [...send.prompt, { type: 'image', mimeType: 'image/png', data: 'AQ==' }]
    })
  ).resolves.toBe('turnEndRequired')
  await expect(steering.steer(connection, 's1', send)).resolves.toBe('injected')
  expect(agent.frames.filter((f) => f.method === method).map((f) => f.params)).toEqual([
    { sessionId: 's1', text: 'Keep the README', clientRequestId: 'msg1' }
  ])
  agent.on(method, (frame) => agent.reply(frame, {}))
  await expect(steering.steer(connection, 's1', send)).rejects.toThrow()
  agent.on(method, (frame) => agent.fail(frame, -32602, 'No active turn'))
  await expect(steering.steer(connection, 's1', send)).resolves.toBe('turnEndRequired')
  expect(() => connection.requestExtension('other/session/steer', {})).toThrow()
})
