import { expect, it } from 'vitest'
import { ORCHESTRATION_CLIENT_AGENT_ASKS_RUNTIME_CAPABILITY } from '../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { pairedServerAccessUnsupported } from './use-paired-server-agent-access'

it("disables a server's switch as soon as either read shows its Orca can't send asks", () => {
  const capable = [ORCHESTRATION_CLIENT_AGENT_ASKS_RUNTIME_CAPABILITY]
  // Not read on this computer yet: the row's own status probe decides.
  expect(pairedServerAccessUnsupported({ supported: null }, ['terminal.v1'])).toBe(true)
  expect(pairedServerAccessUnsupported({ supported: null }, capable)).toBe(false)
  expect(pairedServerAccessUnsupported(undefined, undefined)).toBeNull()
  // This computer's own read wins over the probe.
  expect(pairedServerAccessUnsupported({ supported: false }, capable)).toBe(true)
  expect(pairedServerAccessUnsupported({ supported: true }, ['terminal.v1'])).toBe(false)
})
