import { describe, expect, it } from 'vitest'
import { DOUBAO_ACP_DIALECT } from '../acp-dialects/doubao-dialect'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import { AcpStructuredOptions } from './acp-structured-options'

const DOUBAO_MODES = {
  ask: 'ask_always',
  'accept-edits': 'ask_risky',
  auto: 'ask_risky',
  'full-access': 'always_allow'
}

describe('reportedPermissionMode', () => {
  it('reads a selector with no category by its dialect defaultId', () => {
    const options = new AcpStructuredOptions(DOUBAO_ACP_DIALECT)
    const configOptions: SessionConfigOption[] = [
      {
        id: '_permissions',
        name: 'Permissions',
        type: 'select',
        currentValue: 'always_allow',
        options: [
          { value: 'ask_always', name: 'Ask' },
          { value: 'ask_risky', name: 'Ask on risky' },
          { value: 'always_allow', name: 'Allow all' }
        ]
      }
    ]
    options.adoptSession({ configOptions })
    expect(options.reportedPermissionMode(DOUBAO_MODES)).toBe('full-access')
  })

  it('still reads a category-based selector', () => {
    const options = new AcpStructuredOptions({
      permissionConfig: { category: 'permissions', defaultId: 'allow_all' }
    })
    options.adoptSession({
      configOptions: [
        {
          id: 'allow_all',
          name: 'Permissions',
          category: 'permissions',
          type: 'select',
          currentValue: 'on',
          options: [{ value: 'on', name: 'Allow All' }]
        }
      ]
    })
    expect(options.reportedPermissionMode({ 'full-access': 'on' })).toBe('full-access')
  })
})
