import { describe, expect, it } from 'vitest'
import { DOUBAO_ACP_DIALECT } from '../acp-dialects/doubao-dialect'
import { AcpStructuredOptions } from './acp-structured-options'

describe('AcpStructuredOptions with a permission selector that has no category', () => {
  it('finds and reports the select by its configured id', () => {
    const options = new AcpStructuredOptions(DOUBAO_ACP_DIALECT)
    options.adoptSession(
      {
        configOptions: [
          {
            id: '_permissions',
            name: 'Permissions',
            type: 'select' as const,
            currentValue: 'ask_risky',
            options: [
              { value: 'ask_always', name: 'Always ask' },
              { value: 'ask_risky', name: 'Ask when risky' },
              { value: 'always_allow', name: 'Allow all' }
            ]
          }
        ]
      },
      'loaded'
    )

    expect(options.hasPermissionConfigOption()).toBe(true)
    expect(options.permissionConfigId()).toBe('_permissions')
    expect(
      options.reportedPermissionMode({
        ask: 'ask_always',
        auto: 'ask_risky',
        'full-access': 'always_allow'
      })
    ).toBe('auto')
  })
})
