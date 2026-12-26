import type { ProviderProcessCloseResult } from '../../../provider-process/provider-process-close'
import { acpLaunchSpecFor } from '../../../agent-acp/acp-launch-registry'
import { FakeAcpChild } from '../../process/testing/acp-scripted-connection.test-fixture'

export const OMP = acpLaunchSpecFor('omp')!

export class CommandDiscoveryChild extends FakeAcpChild {
  evidence: ProviderProcessCloseResult | null = null
  get rootVerdict(): ProviderProcessCloseResult['root'] {
    return this.exited ? 'exited' : 'live'
  }
  get lastCloseResult() {
    return this.evidence
  }
  override proveClose = async () => {
    this.exit()
    this.evidence = { root: 'exited' as const, tree: null }
    return true
  }
}
