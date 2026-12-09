import { expect, it, vi } from 'vitest'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { writeAcpSessionOption } from '../options/acp-session-option-write'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import { AgentSessionOptionRejectedError } from '../../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import { applyAcpMessageOptions } from './acp-message-execution-options'

const FLASH = 'opencode-go/deepseek-v4.1-flash'
const MIMO = 'opencode-go/mimo-v2'

function configFor(model: string, effort: string): SessionConfigOption[] {
  const select = (id: string, category: string, currentValue: string, values: string[]) => ({
    id,
    name: id,
    category,
    type: 'select' as const,
    currentValue,
    options: values.map((value) => ({ value, name: value }))
  })
  return [
    select('model', 'model', model, [FLASH, MIMO]),
    select('effort', 'thought_level', effort, ['high', 'default'])
  ]
}

it.each(['opencode', 'kilo', 'mimo-code'])(
  '%s writes a #variant model once, not on every send',
  async (agent) => {
    const spec = acpLaunchSpecFor(agent)!
    const options = new AcpStructuredOptions(spec.dialect)
    options.adoptSession({ configOptions: configFor(MIMO, 'default') }, 'new')
    const writes: string[] = []
    // OpenCode's ACP server takes `provider/model/variant` and reports the variant as the effort.
    const connection = {
      setConfigOption: async (configId: string, value: string) => {
        writes.push(`${configId}=${value}`)
        return { configOptions: configFor(FLASH, 'high') }
      },
      setModel: async () => {
        throw new Error('OpenCode lists a model option')
      }
    }
    const setOption = async (key: string, value: string): Promise<void> => {
      options.notePick(key)
      const bound = { agent: spec.agent, timeoutMs: 1000, key, value }
      await writeAcpSessionOption(connection, options, options.write(key, value)!, bound)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: option application reads only spec and options
    const session = { spec, options } as AcpStructuredSession
    for (let turn = 0; turn < 3; turn += 1) {
      await expect(
        applyAcpMessageOptions(session, { model: `${FLASH}#high` }, setOption, () => true)
      ).resolves.toBe(true)
    }
    expect(writes).toEqual([`model=${FLASH}/high`])
    expect(options.reported()).toEqual({ model: FLASH, effort: 'high' })
    // Switching back from a split #variant to plain model still writes to reset the variant.
    await expect(
      applyAcpMessageOptions(session, { model: FLASH }, setOption, () => true)
    ).resolves.toBe(true)
    expect(writes).toEqual([`model=${FLASH}/high`, `model=${FLASH}`])
  }
)

function antigravityHarness(
  model: string,
  effort: string,
  respond: (configId: string, value: string, options: AcpStructuredOptions) => SessionConfigOption[]
) {
  const spec = acpLaunchSpecFor('antigravity')!
  const options = new AcpStructuredOptions(spec.dialect)
  options.adoptSession({ configOptions: configFor(model, effort) }, 'new')
  const writes: string[] = []
  const connection = {
    setConfigOption: async (configId: string, value: string) => {
      writes.push(`${configId}=${value}`)
      return { configOptions: respond(configId, value, options) }
    },
    setModel: async () => {
      throw new Error('agy lists a model option')
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: option application reads only spec and options
  const session = { spec, options } as AcpStructuredSession
  const setOption = async (key: string, value: string): Promise<void> => {
    options.notePick(key)
    await writeAcpSessionOption(connection, options, options.write(key, value)!, {
      agent: spec.agent,
      timeoutMs: 1000,
      key,
      value
    })
  }
  const send = (requested: Parameters<typeof applyAcpMessageOptions>[1]) =>
    applyAcpMessageOptions(session, requested, setOption, () => true)
  return { options, writes, send }
}

it('skips redundant model and effort writes on a new Antigravity session and idle picks', async () => {
  const { options, writes, send } = antigravityHarness(
    'gemini-4-neon',
    'high',
    (id, value, opts) => {
      const { model = 'gemini-4-neon', effort = 'high' } = opts.read().current
      return configFor(id === 'model' ? value : model, id === 'effort' ? value : effort)
    }
  )
  await expect(send({ model: 'gemini-4-neon', effort: 'high' })).resolves.toBe(true)
  expect(
    options.adoptSatisfiedWrite('model', 'gemini-4-neon', options.write('model', 'gemini-4-neon')!)
  ).toBe(true)
  expect(options.reported()).toEqual({ model: 'gemini-4-neon', effort: 'high' })
  expect(writes).toEqual([])
  await expect(send({ model: 'gemini-3.1-pro', effort: 'high' })).resolves.toBe(true)
  expect(writes).toEqual(['model=gemini-3.1-pro'])
})

it('re-applies effort after agent drift and resends after a withdrawn write', async () => {
  const { options, writes, send } = antigravityHarness(FLASH, 'high', (id, value) =>
    configFor(id === 'model' ? value : MIMO, id === 'effort' ? value : 'default')
  )
  await send({ model: FLASH, effort: 'high' })
  options.adoptConfigOptions(configFor(MIMO, 'default'))
  await send({ model: MIMO, effort: 'high' })
  expect(writes).toEqual(['effort=high'])

  writes.length = 0
  options.invalidateInput('model')
  // A mode-only notification must not clear unobservedCurrent for model.
  options.adoptCurrentMode('accept-edits')
  await send({ model: MIMO })
  expect(writes).toEqual([`model=${MIMO}`])
})

it('rejects pre-write and post-write MODEL_PLACEHOLDER enums and scrubs current model', async () => {
  const { options, writes, send } = antigravityHarness('gemini-3.1-pro', 'low', () =>
    configFor('MODEL_PLACEHOLDER_M532', 'high')
  )
  await expect(send({ model: 'MODEL_PLACEHOLDER_M532' })).rejects.toBeInstanceOf(
    AgentSessionOptionRejectedError
  )
  expect(writes).toEqual([])

  await expect(send({ model: 'gemini-4-neon', effort: 'high' })).rejects.toBeInstanceOf(
    AgentSessionOptionRejectedError
  )
  expect(options.read().current.model).toBe('gemini-3.1-pro')
  expect(options.appliedInput.has('model')).toBe(false)

  // Effort write that poisons model also invalidates appliedInput.model.
  options.adoptOwnWrite('model', 'gemini-3.1-pro')
  await expect(send({ model: 'gemini-3.1-pro', effort: 'high' })).rejects.toBeInstanceOf(
    AgentSessionOptionRejectedError
  )
  expect(options.appliedInput.has('model')).toBe(false)

  options.adoptOwnWrite('model', 'gemini-3.1-pro')
  options.adoptConfigOptions(configFor('MODEL_PLACEHOLDER_M532', 'high'))
  expect(options.read().current.model).toBeUndefined()
  expect(options.appliedInput.has('model')).toBe(false)
})

it('skips an unlisted saved model after a backend replacement while still applying a listed pick', async () => {
  const { options, writes, send } = antigravityHarness(FLASH, 'high', (id, value, opts) => {
    const { model = FLASH, effort = 'high' } = opts.read().current
    return configFor(id === 'model' ? value : model, id === 'effort' ? value : effort)
  })
  options.replacedBackend = true
  await expect(send({ model: 'gemini-4-carbon', effort: 'high' })).resolves.toBe(true)
  expect(writes).toEqual([])
  await expect(send({ model: MIMO, effort: 'high' })).resolves.toBe(true)
  expect(writes).toEqual([`model=${MIMO}`])
})

it('avoids reading option catalogs on restored sessions without unlistedChatModel or backend replacement', async () => {
  const spec = acpLaunchSpecFor('antigravity')!
  const options = new AcpStructuredOptions(spec.dialect)
  options.adoptSession({ configOptions: configFor(FLASH, 'high') }, 'loaded')
  const readSpy = vi.spyOn(options, 'read')
  const writes: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: option application reads only spec and options
  const session = { spec, options } as AcpStructuredSession
  const setOption = async (key: string, value: string): Promise<void> => {
    writes.push(`${key}=${value}`)
  }

  for (let turn = 0; turn < 3; turn += 1) {
    await expect(
      applyAcpMessageOptions(session, { model: FLASH, effort: 'high' }, setOption, () => true)
    ).resolves.toBe(true)
  }
  expect(readSpy).toHaveBeenCalledTimes(0)
  expect(writes).toEqual([])

  // Dialects with unlistedChatModel still translate unlisted CLI model IDs.
  const cursorSpec = acpLaunchSpecFor('cursor')!
  const cursorOptions = new AcpStructuredOptions(cursorSpec.dialect)
  const listedModel = 'claude-opus-4-6'
  cursorOptions.adoptSession(
    {
      configOptions: [
        {
          id: 'model',
          name: 'model',
          category: 'model',
          type: 'select',
          currentValue: 'default',
          options: [
            { value: 'default', name: 'default' },
            { value: listedModel, name: listedModel }
          ]
        },
        {
          id: 'effort',
          name: 'effort',
          category: 'thought_level',
          type: 'select',
          currentValue: 'default',
          options: [
            { value: 'default', name: 'default' },
            { value: 'high', name: 'high' }
          ]
        }
      ]
    },
    'loaded'
  )
  const cursorWrites: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: option application reads only spec and options
  const cursorSession = { spec: cursorSpec, options: cursorOptions } as AcpStructuredSession
  await expect(
    applyAcpMessageOptions(
      cursorSession,
      { model: 'claude-4.6-opus-high-thinking' },
      async (key, value) => {
        cursorWrites.push(`${key}=${value}`)
      },
      () => true
    )
  ).resolves.toBe(true)
  expect(cursorWrites).toEqual([`model=${listedModel}`, 'effort=high'])
})

it('switches Copilot Build/Plan interactionMode via mode without disturbing allow_all permissions', async () => {
  const copilotSpec = acpLaunchSpecFor('copilot')!
  const options = new AcpStructuredOptions(copilotSpec.dialect)
  const agentMode = 'https://agentclientprotocol.com/protocol/session-modes#agent'
  const planMode = 'https://agentclientprotocol.com/protocol/session-modes#plan'
  const makeConfig = (modeValue: string): SessionConfigOption[] => [
    {
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      currentValue: modeValue,
      options: [
        { value: agentMode, name: 'Agent' },
        { value: planMode, name: 'Plan' }
      ]
    },
    {
      id: 'allow_all',
      name: 'Permissions',
      category: 'permissions',
      type: 'select',
      currentValue: 'auto',
      options: [
        { value: 'off', name: 'Manual' },
        { value: 'auto', name: 'Assisted' },
        { value: 'on', name: 'Allow All' }
      ]
    }
  ]
  options.adoptSession({ configOptions: makeConfig(agentMode) }, 'new')
  const writes: string[] = []
  const connection = {
    setConfigOption: async (configId: string, value: string) => {
      writes.push(`${configId}=${value}`)
      return { configOptions: makeConfig(value) }
    },
    setModel: async () => ({})
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: option application reads only spec and options
  const session = { spec: copilotSpec, options } as AcpStructuredSession
  const setOption = async (key: string, value: string): Promise<void> => {
    options.notePick(key)
    await writeAcpSessionOption(connection, options, options.write(key, value)!, {
      agent: copilotSpec.agent,
      timeoutMs: 1000,
      key,
      value
    })
  }
  await expect(
    applyAcpMessageOptions(session, { interactionMode: 'plan' }, setOption, () => true)
  ).resolves.toBe(true)
  await expect(
    applyAcpMessageOptions(session, { interactionMode: 'plan' }, setOption, () => true)
  ).resolves.toBe(true)
  await expect(
    applyAcpMessageOptions(session, { interactionMode: 'default' }, setOption, () => true)
  ).resolves.toBe(true)
  expect(writes).toEqual([`mode=${planMode}`, `mode=${agentMode}`])
  expect(options.reportedPermissionMode(copilotSpec.permissionModeConfig?.values)).toBe('auto')
})

it('reads the enforced Doubao permission when the ACP selector has no category', () => {
  const spec = acpLaunchSpecFor('doubao')!
  const options = new AcpStructuredOptions(spec.dialect)
  options.adoptSession(
    {
      configOptions: [
        {
          id: '_permissions',
          name: 'Permissions',
          type: 'select',
          currentValue: 'ask_always',
          options: [{ value: 'ask_always', name: 'Always ask' }]
        }
      ]
    },
    'new'
  )
  expect(options.reportedPermissionMode(spec.permissionModeConfig?.values)).toBe('ask')
})
