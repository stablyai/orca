import { expect, it } from 'vitest'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import { GROK_ACP_DIALECT } from './grok-dialect'

it('exposes and writes the Fast option advertised by a Grok session', () => {
  const options = new AcpStructuredOptions(GROK_ACP_DIALECT)
  options.adoptSession({
    configOptions: [
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        currentValue: 'grok-4.7',
        options: [{ value: 'grok-4.7', name: 'Grok 4.7' }]
      },
      {
        id: 'fast',
        name: 'Speed',
        type: 'select',
        currentValue: 'true',
        options: [
          { value: 'false', name: 'Standard' },
          { value: 'true', name: 'Fast' }
        ]
      }
    ]
  })

  expect(options.read().fastModeSupport).toEqual({ supported: true })
  expect(options.read().current.fastMode).toBe(true)
  expect(options.read().models[0]?.supportsFastMode).toBe(true)
  expect(options.write('fastMode', 'false')).toEqual({
    method: 'config',
    configId: 'fast',
    value: 'false'
  })
})
