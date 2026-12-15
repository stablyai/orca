// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'

import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { checksPanelLoadErrorMessage } from './checks-panel-forge-owner'

describe('checksPanelLoadErrorMessage', () => {
  it('drops Electron’s invoke wrapper from a failed checks read', () => {
    const message = checksPanelLoadErrorMessage(
      new Error("Error invoking remote method 'gh:getPRChecks': Error: HTTP 401: Bad credentials"),
      LOCAL_EXECUTION_HOST_ID
    )

    expect(message).toContain('HTTP 401: Bad credentials')
    expect(message).not.toContain('Error invoking remote method')
  })
})
