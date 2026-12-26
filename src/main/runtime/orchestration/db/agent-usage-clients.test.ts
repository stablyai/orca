import { expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'

it('hands out the host usage stores while the automation service is deferred', () => {
  const runtime = new OrcaRuntimeService(null)
  expect(runtime.parts.orchestration.agentUsageClients()).toBeNull()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime only stores and hands back this object.
  const claudeUsage = {} as never
  runtime.parts.orchestration.setAgentUsageClients({ claudeUsage, codexUsage: null })
  expect(runtime.parts.orchestration.agentUsageClients()).toEqual({ claudeUsage, codexUsage: null })
})
