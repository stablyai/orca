import { expect, it } from 'vitest'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { openingMessageOptions } from '../../native-chat/agent-session-wire/options/structured-agent-session-execution-options'
import { resolveAcpOptionWrite } from './acp-option-write-resolution'

const FLASH = 'opencode-go/deepseek-v4.1-flash'

// The shape OpenCode 2.x reports in session/new (see fixtures/opencode-v2.0.21-model-efforts.json).
function config(model: string, effort: string): SessionConfigOption[] {
  const select = (id: string, category: string, currentValue: string, values: string[]) => ({
    id,
    name: id,
    category,
    type: 'select' as const,
    currentValue,
    options: values.map((value) => ({ value, name: value }))
  })
  return [
    select('model', 'model', model, [FLASH]),
    select('effort', 'thought_level', effort, ['low', 'high', 'max', 'default'])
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
