import { tmpdir } from 'node:os'
import { expect, it, onTestFinished } from 'vitest'
import { newChatPermissionMode } from '../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { CODEBUDDY_LAUNCH_SPEC } from '../../codebuddy/codebuddy-acp-launch-spec'
import { HERMES_LAUNCH_SPEC } from '../../hermes/hermes-acp-launch-spec'
import { SetSessionConfigOptionRequestSchema } from '../generated/acp-protocol.generated'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import { acpLaunchPermission } from '../launch/acp-launch-permission-modes'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { applyAcpPermissionModeWithDeferral } from './acp-deferred-permission-mode'
import { acpRunningPermission, applyAcpHandshakePermissionMode } from './acp-live-permission-mode'
import { AcpStructuredOptions } from './acp-structured-options'

const hermesModes = ['default', 'accept_edits', 'dont_ask']

async function openChat(
  spec: AcpLaunchSpec,
  setting: string,
  ids: string[],
  selector?: { id: string; currentValue: string }
) {
  const connection = new FakeAcpChild({ command: spec.command, args: [] }, {})
  const { agent } = connection
  onTestFinished(async () => {
    await connection.close()
    agent.close()
  })
  const configOptions = selector
    ? [{ ...selector, name: 'Edits', category: 'mode', type: 'select', options: [] }]
    : []
  agent.on('initialize', (frame) => agent.reply(frame, { protocolVersion: 1 }))
  agent.on('session/new', (frame) =>
    agent.reply(frame, {
      sessionId: 's',
      modes: { currentModeId: 'default', availableModes: ids.map((id) => ({ id, name: id })) },
      configOptions
    })
  )
  agent.on('session/set_mode', (frame) => agent.reply(frame, {}))
  agent.on('session/set_config_option', (frame) => {
    const { value } = SetSessionConfigOptionRequestSchema.parse(frame.params)
    agent.reply(frame, { configOptions: configOptions.map((o) => ({ ...o, currentValue: value })) })
  })
  const wanted = newChatPermissionMode(spec.agent, setting)!
  const options = new AcpStructuredOptions(spec.dialect)
  const launch = acpLaunchPermission(spec, wanted === 'full-access', wanted)
  const child = { spec, connection, options, ...launch }
  const started = await connection.start({ cwd: tmpdir(), mcpServers: [] })
  options.adoptSession(started.response, 'new')
  await applyAcpHandshakePermissionMode({
    child,
    connection,
    options,
    wanted,
    agentName: spec.agent,
    reopen: false,
    assertStarting: () => {}
  })
  return { child, agent }
}

it('applies a Hermes bot permission and later picks without a config selector', async () => {
  const { child, agent } = await openChat(HERMES_LAUNCH_SPEC, 'full-access', hermesModes)
  const pick = (setting: string) =>
    applyAcpPermissionModeWithDeferral(child, newChatPermissionMode('hermes', setting)!, {
      timeoutMs: 1000
    })
  expect(acpRunningPermission(child)).toBe('full-access')
  await pick('ask')
  expect(child.permission).toBe('ask')
  await pick('acceptEdits')
  expect(acpRunningPermission(child)).toBe('accept-edits')
  await pick('bypassPermissions')
  await pick('default')
  await pick('dontAsk')
  await pick('auto')
  expect(acpRunningPermission(child)).toBe('ask')
  const writes = agent.frames.filter((frame) => frame.method === 'session/set_mode')
  expect(writes.map((frame) => frame.params)).toEqual([
    { sessionId: 's', modeId: 'dont_ask' },
    { sessionId: 's', modeId: 'default' },
    { sessionId: 's', modeId: 'accept_edits' },
    { sessionId: 's', modeId: 'dont_ask' },
    { sessionId: 's', modeId: 'default' },
    { sessionId: 's', modeId: 'dont_ask' },
    { sessionId: 's', modeId: 'default' }
  ])
  agent.on('session/set_mode', (frame) => agent.fail(frame, -32602, 'invalid_params'))
  await expect(pick('full-access')).rejects.toThrow('invalid_params')
  expect(child.permission).toBe('ask')
  expect(acpRunningPermission(child)).toBe('ask')
  agent.on('session/set_mode', (frame) => {
    agent.reply(frame, {})
    child.options.adoptCurrentMode('default')
  })
  await expect(pick('full-access')).rejects.toThrow('Permission mode could not be confirmed')
  expect(child.permission).toBe('ask')
})

it('distinguishes Hermes edit modes from agents with a camelCase permission selector', async () => {
  const buddy = await openChat(CODEBUDDY_LAUNCH_SPEC, 'accept-edits', ['default', 'acceptEdits'], {
    id: 'mode',
    currentValue: 'default'
  })
  expect(buddy.agent.frames.at(-1)).toMatchObject({
    method: 'session/set_config_option',
    params: { configId: 'mode', value: 'acceptEdits' }
  })
  expect(acpRunningPermission(buddy.child)).toBe('accept-edits')
  const hermes = await openChat(HERMES_LAUNCH_SPEC, 'accept-edits', hermesModes, {
    id: 'edit_approval_policy',
    currentValue: 'ask'
  })
  expect(hermes.agent.frames.at(-1)).toMatchObject({
    method: 'session/set_mode',
    params: { modeId: 'accept_edits' }
  })
  expect(acpRunningPermission(hermes.child)).toBe('accept-edits')
  hermes.child.options.adoptCurrentMode('default')
  expect(acpRunningPermission(hermes.child)).toBe('ask')
})
