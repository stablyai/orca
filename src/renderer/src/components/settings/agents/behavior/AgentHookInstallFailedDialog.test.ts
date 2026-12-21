import { describe, expect, it } from 'vitest'
import { translate } from '@/i18n/i18n'
import type { AgentHookInstallStatus } from '../../../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { agentHookFailureLine } from './AgentHookInstallFailedDialog'

describe('agentHookFailureLine', () => {
  it('gives a failed write with no detail a reason', () => {
    const status: AgentHookInstallStatus = {
      agent: 'codex',
      state: 'not_installed',
      configPath: '/qa/.codex/hooks.json',
      managedHooksPresent: false,
      detail: null
    }
    expect(agentHookFailureLine(status, translate)).toBe('Unknown error')
  })
})
