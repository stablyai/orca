import { expect, it } from 'vitest'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import { GROK_ACP_DIALECT } from './grok-dialect'

const MODEL_OPTION: SessionConfigOption = {
  id: 'model',
  name: 'Model',
  category: 'model',
  type: 'select',
  currentValue: 'grok-4.7',
  options: [
    { value: 'grok-4.7', name: 'Grok 4.7' },
    { value: 'grok-4.6', name: 'Grok 4.6' }
  ]
}

const FAST_OPTION: SessionConfigOption = {
  id: 'fast',
  name: 'Speed',
  type: 'select',
  currentValue: 'true',
  options: [
    { value: 'false', name: 'Standard' },
    { value: 'true', name: 'Fast' }
  ]
}

it('exposes Grok advertised fast select option and maps fastMode writes to configId fast', () => {
  const options = new AcpStructuredOptions(GROK_ACP_DIALECT)
  options.adoptSession({ configOptions: [MODEL_OPTION, FAST_OPTION] }, 'new')

  const menu = options.read()
  expect(menu.fastModeSupport).toEqual({ supported: true })
  expect(menu.current.fastMode).toBe(true)
  expect(menu.current.confirmed).toContain('fastMode')
  expect(menu.models.find((model) => model.id === 'grok-4.7')?.supportsFastMode).toBe(true)
  expect(menu.models.find((model) => model.id === 'grok-4.6')?.supportsFastMode).toBeUndefined()
  expect(options.write('fastMode', 'false')).toEqual({
    method: 'config',
    configId: 'fast',
    value: 'false'
  })
})

it('omits Fast support and writes when Grok does not advertise the fast option', () => {
  const options = new AcpStructuredOptions(GROK_ACP_DIALECT)
  options.adoptSession({ configOptions: [MODEL_OPTION] }, 'new')

  const menu = options.read()
  expect(menu.fastModeSupport).toBeUndefined()
  expect(menu.current.fastMode).toBeUndefined()
  expect(options.write('fastMode', 'true')).toBeNull()
})
