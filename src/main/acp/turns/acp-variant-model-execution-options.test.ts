import { expect, it } from 'vitest'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { writeAcpSessionOption } from '../options/acp-session-option-write'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import { applyAcpMessageOptions } from './acp-message-execution-options'

it('normalizes a concrete Trae variant without ping-ponging model and effort writes', async () => {
  const spec = acpLaunchSpecFor('trae')!
  const configOptions: SessionConfigOption[] = [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: 'Kimi-K3.1-Pro',
      options: [{ value: 'Kimi-K3.1-Pro', name: 'Kimi-K3.1-Pro' }]
    },
    {
      id: 'reasoning_effort',
      name: 'Reasoning',
      category: 'thought_level',
      type: 'select',
      currentValue: 'xhigh',
      options: ['low', 'high', 'xhigh'].map((value) => ({ value, name: value }))
    }
  ]
  const options = new AcpStructuredOptions(spec.dialect)
  options.adoptSession(
    {
      models: {
        currentModelId: 'Kimi-K3.1-Pro/max/xhigh',
        availableModels: ['low', 'high', 'xhigh'].flatMap((effort) => [
          { modelId: `Kimi-K3.1-Pro/${effort}`, name: `Kimi-K3.1-Pro (${effort})` },
          { modelId: `Kimi-K3.1-Pro/max/${effort}`, name: `Kimi-K3.1-Pro (${effort}, max)` }
        ])
      },
      configOptions
    },
    'new'
  )
  const writes: string[] = []
  const connection = {
    setConfigOption: async (configId: string, value: string) => {
      writes.push(`${configId}=${value}`)
      return { configOptions }
    },
    setModel: async (modelId: string) => {
      writes.push(`model=${modelId}`)
      return {}
    }
  }
  const setOption = async (key: string, value: string): Promise<void> => {
    options.notePick(key)
    await writeAcpSessionOption(connection, options, options.write(key, value)!, {
      agent: spec.agent,
      timeoutMs: 1000,
      key,
      value
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: option application reads only spec and options
  const session = { spec, options } as AcpStructuredSession
  const send = (requested: Parameters<typeof applyAcpMessageOptions>[1]) =>
    applyAcpMessageOptions(session, requested, setOption, () => true)

  await expect(send({ model: 'Kimi-K3.1-Pro/max', effort: 'low' })).resolves.toBe(true)
  await expect(send({ model: 'Kimi-K3.1-Pro/max/xhigh' })).resolves.toBe(true)
  await expect(send({ model: 'Kimi-K3.1-Pro/max/xhigh' })).resolves.toBe(true)
  expect(writes).toEqual([
    'model=Kimi-K3.1-Pro/max/xhigh',
    'model=Kimi-K3.1-Pro/max/low',
    'model=Kimi-K3.1-Pro/max/xhigh'
  ])
})
