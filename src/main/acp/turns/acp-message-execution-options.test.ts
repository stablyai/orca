import { expect, it } from 'vitest'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { writeAcpSessionOption } from '../options/acp-session-option-write'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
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
  }
)

it('does not resend a model the agent already reports as current', async () => {
  // agy re-applies a resent model as its internal enum, which its executor then rejects.
  const spec = acpLaunchSpecFor('antigravity')!
  const options = new AcpStructuredOptions(spec.dialect)
  options.adoptSession({ configOptions: configFor(MIMO, 'default') }, 'new')
  const writes: string[] = []
  const connection = {
    setConfigOption: async (configId: string, value: string) => {
      writes.push(`${configId}=${value}`)
      return { configOptions: configFor(MIMO, 'default') }
    },
    setModel: async () => {
      throw new Error('agy lists a model option')
    }
  }
  const setOption = async (key: string, value: string): Promise<void> => {
    options.notePick(key)
    const bound = { agent: spec.agent, timeoutMs: 1000, key, value }
    await writeAcpSessionOption(connection, options, options.write(key, value)!, bound)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: option application reads only spec and options
  const session = { spec, options } as AcpStructuredSession
  for (let turn = 0; turn < 2; turn += 1) {
    await expect(
      applyAcpMessageOptions(session, { model: MIMO }, setOption, () => true)
    ).resolves.toBe(true)
  }
  expect(writes).toEqual([])
  expect(options.appliedInput.get('model')).toBe(MIMO)
})

it('writes the effort a satisfied model pick retired', async () => {
  // A skipped model write still retires model-dependent inputs, as a sent one does.
  const spec = acpLaunchSpecFor('antigravity')!
  const options = new AcpStructuredOptions(spec.dialect)
  options.adoptSession({ configOptions: configFor(MIMO, 'default') }, 'new')
  options.appliedInput.set('model', FLASH)
  options.appliedInput.set('effort', 'high')
  const writes: string[] = []
  const connection = {
    setConfigOption: async (configId: string, value: string) => {
      writes.push(`${configId}=${value}`)
      return { configOptions: configFor(MIMO, 'high') }
    },
    setModel: async () => {
      throw new Error('agy lists a model option')
    }
  }
  const setOption = async (key: string, value: string): Promise<void> => {
    options.notePick(key)
    const bound = { agent: spec.agent, timeoutMs: 1000, key, value }
    await writeAcpSessionOption(connection, options, options.write(key, value)!, bound)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: option application reads only spec and options
  const session = { spec, options } as AcpStructuredSession
  await expect(
    applyAcpMessageOptions(session, { model: MIMO, effort: 'high' }, setOption, () => true)
  ).resolves.toBe(true)
  expect(writes).toEqual(['effort=high'])
})

it('skips the effort a satisfied model pick leaves observed', async () => {
  // No write ran, so the reported MIMO/high still counts; sending effort again would be redundant.
  const spec = acpLaunchSpecFor('antigravity')!
  const options = new AcpStructuredOptions(spec.dialect)
  options.adoptSession({ configOptions: configFor(MIMO, 'high') }, 'new')
  const writes: string[] = []
  const connection = {
    setConfigOption: async (configId: string, value: string) => {
      writes.push(`${configId}=${value}`)
      return { configOptions: configFor(MIMO, 'high') }
    },
    setModel: async () => {
      throw new Error('agy lists a model option')
    }
  }
  const setOption = async (key: string, value: string): Promise<void> => {
    options.notePick(key)
    const bound = { agent: spec.agent, timeoutMs: 1000, key, value }
    await writeAcpSessionOption(connection, options, options.write(key, value)!, bound)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: option application reads only spec and options
  const session = { spec, options } as AcpStructuredSession
  await expect(
    applyAcpMessageOptions(session, { model: MIMO, effort: 'high' }, setOption, () => true)
  ).resolves.toBe(true)
  expect(writes).toEqual([])
})

it('resends a fastMode value a withdrawn write left unobserved', async () => {
  const spec = acpLaunchSpecFor('cursor')!
  const options = new AcpStructuredOptions(spec.dialect)
  const fast: SessionConfigOption = {
    id: 'fast',
    name: 'fast',
    category: 'fast',
    type: 'select',
    currentValue: 'false',
    options: ['true', 'false'].map((value) => ({ value, name: value }))
  }
  options.adoptSession({ configOptions: [fast] }, 'new')
  options.invalidateInput('fastMode')
  const writes: string[] = []
  const connection = {
    setConfigOption: async (configId: string, value: string) => {
      writes.push(`${configId}=${value}`)
      return { configOptions: [fast] }
    },
    setModel: async () => {
      throw new Error('cursor lists a model option')
    }
  }
  const setOption = async (key: string, value: string): Promise<void> => {
    options.notePick(key)
    const bound = { agent: spec.agent, timeoutMs: 1000, key, value }
    await writeAcpSessionOption(connection, options, options.write(key, value)!, bound)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: option application reads only spec and options
  const session = { spec, options } as AcpStructuredSession
  await expect(
    applyAcpMessageOptions(session, { fastMode: 'false' }, setOption, () => true)
  ).resolves.toBe(true)
  expect(writes).toEqual(['fast=false'])
})

it('resends the reported value once a withdrawn write leaves the agent unobserved', async () => {
  // A withdrawn write may still land; the stale currentValue proves nothing, so the value goes out.
  const spec = acpLaunchSpecFor('antigravity')!
  const options = new AcpStructuredOptions(spec.dialect)
  options.adoptSession({ configOptions: configFor(MIMO, 'default') }, 'new')
  options.invalidateInput('model')
  const writes: string[] = []
  const connection = {
    setConfigOption: async (configId: string, value: string) => {
      writes.push(`${configId}=${value}`)
      return { configOptions: configFor(MIMO, 'default') }
    },
    setModel: async () => {
      throw new Error('agy lists a model option')
    }
  }
  const setOption = async (key: string, value: string): Promise<void> => {
    options.notePick(key)
    const bound = { agent: spec.agent, timeoutMs: 1000, key, value }
    await writeAcpSessionOption(connection, options, options.write(key, value)!, bound)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: option application reads only spec and options
  const session = { spec, options } as AcpStructuredSession
  await expect(
    applyAcpMessageOptions(session, { model: MIMO }, setOption, () => true)
  ).resolves.toBe(true)
  expect(writes).toEqual([`model=${MIMO}`])
})
