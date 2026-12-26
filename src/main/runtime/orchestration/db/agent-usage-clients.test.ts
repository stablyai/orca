import { expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'

it('hands out the host usage stores while the automation service is deferred', () => {
  const runtime = new OrcaRuntimeService(null)
  expect(runtime.agentUsageClients()).toBeNull()
  const claudeUsage = {} as never
  runtime.setAgentUsageClients({ claudeUsage, codexUsage: null })
  expect(runtime.agentUsageClients()).toEqual({ claudeUsage, codexUsage: null })
})
