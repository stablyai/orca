import { describe, expect, it } from 'vitest'
import { translate } from '@/i18n/i18n'
import type { AgentHookInstallStatus } from '../../../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { agentHookFailureLine, agentHookSyntaxErrorPaths } from './AgentHookInstallFailedDialog'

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

describe('agentHookSyntaxErrorPaths', () => {
  const failure = (
    configPath: string,
    failureKind?: AgentHookInstallStatus['failureKind']
  ): AgentHookInstallStatus => ({
    agent: 'claude',
    state: 'error',
    configPath,
    managedHooksPresent: false,
    detail: 'failed',
    failureKind
  })

  it('names the files only when every failure is a syntax error at a known path', () => {
    expect(
      agentHookSyntaxErrorPaths([failure('/qa/a.json', 'parse'), failure('/qa/b.json', 'parse')])
    ).toEqual(['/qa/a.json', '/qa/b.json'])
    expect(agentHookSyntaxErrorPaths([failure('/qa/a.json', 'parse'), failure('/qa/b.json')])).toBe(
      null
    )
    expect(agentHookSyntaxErrorPaths([failure('/qa/a.json', 'write')])).toBe(null)
    expect(agentHookSyntaxErrorPaths([failure('', 'parse')])).toBe(null)
  })
})
