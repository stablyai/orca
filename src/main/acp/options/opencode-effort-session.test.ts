import { expect, it } from 'vitest'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { openingMessageOptions } from '../../native-chat/agent-session-wire/options/structured-agent-session-execution-options'
import { AgentSessionOptionRejectedError } from '../../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import { applyAcpMessageOptions } from '../turns/acp-message-execution-options'
import { applyAcpSessionOption } from './acp-session-option-write'
import { AcpStructuredOptions } from './acp-structured-options'
import { resolveAcpOptionWrite } from './acp-option-write-resolution'

const FLASH = 'opencode-go/deepseek-v4.1-flash'
const GEMINI = 'google/gemini-3.8-flash'
const LONGCAT = 'opencode/longcat-2.5-preview-free'

// The shape OpenCode 2.x reports in session/new (see fixtures/opencode-v2.0.21-model-efforts.json).
function config(
  model: string,
  effort: string | null,
  efforts: readonly string[] = ['low', 'high', 'max', 'default']
): SessionConfigOption[] {
  const select = (
    id: string,
    category: string,
    currentValue: string,
    values: readonly string[]
  ) => ({
    id,
    name: id,
    category,
    type: 'select' as const,
    currentValue,
    options: values.map((value) => ({ value, name: value }))
  })
  return [
    select('model', 'model', model, [FLASH, GEMINI, LONGCAT]),
    ...(effort !== null ? [select('effort', 'thought_level', effort, efforts)] : [])
  ]
}

it('seeds the OpenCode worker with the requested effort variant', () => {
  const dialect = acpLaunchSpecFor('opencode')!.dialect
  expect(openingMessageOptions({ model: FLASH, effort: 'max' })).toEqual({
    options: { model: FLASH, effort: 'max' }
  })
  expect(resolveAcpOptionWrite(dialect, config(FLASH, 'low'), null, 'effort', 'max')).toEqual({
    method: 'config',
    configId: 'effort',
    value: 'max'
  })
})

it('keeps the model default when the effort is omitted', () => {
  expect(openingMessageOptions({ model: FLASH })).toEqual({ options: { model: FLASH } })
})

it('applies an offered OpenCode effort and rejects an explicit effort absent from the live menu', async () => {
  const spec = acpLaunchSpecFor('opencode')!
  const options = new AcpStructuredOptions(spec.dialect)
  const menuFor = (model: string, effort?: string): SessionConfigOption[] => {
    if (model === GEMINI) {
      return config(GEMINI, effort ?? 'default', ['low', 'medium', 'high', 'default'])
    }
    if (model === LONGCAT) {
      return config(LONGCAT, null)
    }
    return config(FLASH, effort ?? 'default')
  }
  let currentModel = FLASH
  let currentEffort: string | undefined = 'default'
  options.adoptSession({ configOptions: menuFor(currentModel, currentEffort) }, 'new')
  const writes: string[] = []
  const connection = {
    setConfigOption: async (configId: string, value: string) => {
      writes.push(`${configId}=${value}`)
      if (configId === 'model') {
        currentModel = value
        currentEffort = value === LONGCAT ? undefined : 'default'
      } else if (configId === 'effort') {
        currentEffort = value
      }
      return { configOptions: menuFor(currentModel, currentEffort) }
    },
    setModel: async () => ({})
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: option application reads only spec, options, and connection.
  const session = { spec, options, connection } as unknown as AcpStructuredSession
  const setOption = (key: string, value: string) =>
    applyAcpSessionOption(session, { key, value }, { agent: spec.agent, timeoutMs: 1_000 })

  // Offered effort (`high` on google/gemini-3.8-flash) applies after switching model.
  await expect(
    applyAcpMessageOptions(session, { model: GEMINI, effort: 'high' }, setOption, () => true)
  ).resolves.toBe(true)
  expect(writes).toEqual([`model=${GEMINI}`, 'effort=high'])

  // Unoffered effort (`max` on google/gemini-3.8-flash) is rejected instead of silently dropped.
  writes.length = 0
  await expect(
    applyAcpMessageOptions(session, { model: GEMINI, effort: 'max' }, setOption, () => true)
  ).rejects.toThrow(AgentSessionOptionRejectedError)
  expect(writes).toEqual([])

  // Explicit effort on a model without any effort menu is also rejected; default stays allowed.
  await expect(
    applyAcpMessageOptions(session, { model: LONGCAT, effort: 'high' }, setOption, () => true)
  ).rejects.toThrow(AgentSessionOptionRejectedError)
  expect(writes).toEqual([`model=${LONGCAT}`])

  writes.length = 0
  await expect(
    applyAcpMessageOptions(session, { model: LONGCAT, effort: 'default' }, setOption, () => true)
  ).resolves.toBe(true)
  expect(writes).toEqual([])
})
