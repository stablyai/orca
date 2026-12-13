import { describe, expect, it, vi } from 'vitest'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { installPtyRuntimeController } from './controller'
import type { PtyRuntimeControllerDeps } from './controller-deps'
import type { RuntimePtyController } from '../../../runtime/terminal/lifecycle/runtime-pty-controller-contract'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: false
}))

describe('switch-off parity: installPtyRuntimeController.adoptStablePane', () => {
  it('rejects immediately when signal is already aborted instead of waiting on localPtyStartupPromise', async () => {
    expect(ORCA_LAYOUT_OWNER_IS_MAIN).toBe(false)
    let releaseStartup!: () => void
    const pendingStartup = new Promise<void>((resolve) => {
      releaseStartup = resolve
    })

    let installedController: RuntimePtyController | undefined
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial controller deps fixture covering adoptStablePane and getLocalPtyStartupPromise.
    const deps = {
      runtime: {
        setPtyController: (controller: RuntimePtyController) => {
          installedController = controller
        }
      },
      adoptStablePane: vi.fn(async (args: { signal?: AbortSignal }) => {
        if (args.signal?.aborted) {
          throw new Error('client_disconnected')
        }
        return null
      }),
      requestSerializedBuffer: vi.fn(),
      getLocalPtyStartupPromise: () => pendingStartup
    } as unknown as PtyRuntimeControllerDeps

    installPtyRuntimeController(deps)
    expect(installedController?.adoptStablePane).toBeDefined()

    const abortController = new AbortController()
    abortController.abort()

    let settled = false
    const adoptPromise = installedController!.adoptStablePane!({
      tabId: 'tab-1',
      leafId: 'leaf-1',
      worktreeId: 'wt-1',
      connectionId: null,
      preAllocatedHandle: 'term-1',
      cols: 80,
      rows: 24,
      cwd: '/tmp',
      signal: abortController.signal
    }).then(
      () => {
        settled = true
      },
      () => {
        settled = true
      }
    )

    for (let i = 0; i < 10; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    const rejectedImmediately = settled

    releaseStartup()
    await adoptPromise

    expect(rejectedImmediately).toBe(true)
  })
})
