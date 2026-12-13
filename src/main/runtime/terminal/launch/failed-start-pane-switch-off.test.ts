import { describe, expect, it } from 'vitest'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { withDurableRuntimeStore } from '../../construction/test-context/runtime-durable-store-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'

const LEAF = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

class PaneStarterProbe extends OrcaRuntimeService {
  paneStarterCalls = 0

  protected override paneStarter() {
    this.paneStarterCalls += 1
    return super.paneStarter()
  }
}

describe.skipIf(ORCA_LAYOUT_OWNER_IS_MAIN)('natural PTY exit with switch off', () => {
  it('does not allocate PaneStarter when a PTY ends on its own', async () => {
    const session = getDefaultWorkspaceSession()
    const store = withDurableRuntimeStore({
      getWorkspaceSession: () => session,
      getWorkspaceSessionHostIds: () => ['local'],
      setWorkspaceSession: () => undefined,
      getSettings: () => ({}),
      flushOrThrow: () => undefined
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake carries every store method a natural exit reaches.
    const runtime = new PaneStarterProbe(store as never)
    runtime.registerPty('pty-natural-exit', 'wt', null, { tabId: 'tab-1', leafId: LEAF })

    await runtime.onPtyExit('pty-natural-exit', 0)

    expect(runtime.paneStarterCalls).toBe(0)
  })
})
