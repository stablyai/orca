// Switch-off main must never advertise layout intents, register layout write RPCs, watch the store via WorkspaceLayoutStream, or start main surfaces.

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import {
  LAYOUT_OWNER_ENV,
  LAYOUT_OWNER_GLOBAL,
  LAYOUT_OWNER_RESOLVED_ENV,
  type LayoutOwnerStartupScope
} from '../../../../shared/workspace-layout/layout-owner-startup'
import {
  LAYOUT_EMPTY_GROUPS_CAPABILITY,
  LAYOUT_INTENTS_RUNTIME_CAPABILITY,
  LAYOUT_REOPEN_HELD_PANES_CAPABILITY
} from '../../../../shared/workspace-layout/published-layout/layout-intents-capability'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

const originalOwnerEnv = process.env[LAYOUT_OWNER_ENV]
const originalResolvedEnv = process.env[LAYOUT_OWNER_RESOLVED_ENV]
const startupScope: LayoutOwnerStartupScope = globalThis
const originalGlobalOwner = startupScope[LAYOUT_OWNER_GLOBAL]

function restoreLayoutOwnerEnv(): void {
  if (originalOwnerEnv === undefined) {
    delete process.env[LAYOUT_OWNER_ENV]
  } else {
    process.env[LAYOUT_OWNER_ENV] = originalOwnerEnv
  }
  if (originalResolvedEnv === undefined) {
    delete process.env[LAYOUT_OWNER_RESOLVED_ENV]
  } else {
    process.env[LAYOUT_OWNER_RESOLVED_ENV] = originalResolvedEnv
  }
  if (originalGlobalOwner === undefined) {
    delete startupScope[LAYOUT_OWNER_GLOBAL]
  } else {
    startupScope[LAYOUT_OWNER_GLOBAL] = originalGlobalOwner
  }
}

function setSwitchOff(): void {
  vi.resetModules()
  delete startupScope[LAYOUT_OWNER_GLOBAL]
  process.env[LAYOUT_OWNER_RESOLVED_ENV] = 'window'
  process.env[LAYOUT_OWNER_ENV] = 'window'
}

describe('switch-off main frame stream isolation', () => {
  afterEach(() => {
    vi.resetModules()
    restoreLayoutOwnerEnv()
  })

  it('omits layout-owner capabilities and layout write RPC methods when the switch is off', async () => {
    setSwitchOff()
    const { darkSwitchRuntimeCapabilities } =
      await import('../../construction/dark-switch-runtime-capabilities')
    const { EAGER_SERVICE_RPC_METHODS } =
      await import('../../rpc/methods/eager-rpc-method-registry')

    const capabilities = darkSwitchRuntimeCapabilities()
    expect(capabilities).not.toContain(LAYOUT_INTENTS_RUNTIME_CAPABILITY)
    expect(capabilities).not.toContain(LAYOUT_REOPEN_HELD_PANES_CAPABILITY)
    expect(capabilities).not.toContain(LAYOUT_EMPTY_GROUPS_CAPABILITY)

    const methodNames = EAGER_SERVICE_RPC_METHODS.map((method) => method.name)
    expect(methodNames).not.toContain('layout.apply')
    expect(methodNames).not.toContain('layout.reopenHeldPanes')
    expect(methodNames).not.toContain('layout.startWslHeldPanes')
    expect(methodNames).not.toContain('layout.reportView')
  })

  it('never watches store writes or projects layouts from WorkspaceLayoutStream or OrcaRuntimeService when the switch is off', async () => {
    setSwitchOff()
    const { WorkspaceLayoutStream } = await import('./workspace-layout-stream')
    const { startedMainTerminalSurfaces } = await import('./main-terminal-surfaces')
    const { OrcaRuntimeService } = await import('../../orca-runtime')

    const onWorkspaceSessionWritten = vi.fn(() => () => {})
    const onWorkspaceSessionOperationEnded = vi.fn(() => () => {})
    const getWorkspaceSession = vi.fn(() => getDefaultWorkspaceSession())
    const getWorkspaceSessionHostIds = vi.fn((): ExecutionHostId[] => [LOCAL_EXECUTION_HOST_ID])

    const stream = new WorkspaceLayoutStream({
      store: () => ({
        getWorkspaceSession,
        getWorkspaceSessionHostIds,
        onWorkspaceSessionWritten,
        onWorkspaceSessionOperationEnded
      }),
      homeHostId: () => LOCAL_EXECUTION_HOST_ID,
      liveTitle: () => null,
      paneStartFact: () => null
    })

    stream.markLiveTitlesDirty('pty-1')
    const reply = await stream.replyAfterCommit(async () => ({ ok: true as const }))
    expect(reply).toEqual({ ok: true, frameSeq: 0 })
    expect(onWorkspaceSessionWritten).not.toHaveBeenCalled()
    expect(onWorkspaceSessionOperationEnded).not.toHaveBeenCalled()
    expect(getWorkspaceSession).not.toHaveBeenCalled()

    const runtime = new OrcaRuntimeService(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test store stub covering the methods read by constructor and syncWindowGraph.
      {
        getRepos: () => [],
        getWorktreeMeta: () => undefined,
        getWorkspaceSession,
        getWorkspaceSessionHostIds,
        onWorkspaceSessionWritten,
        onWorkspaceSessionOperationEnded,
        getSettings: () => ({ tabAutoGenerateTitle: false })
      } as never
    )
    const { observeWorkspaceLayoutFrames, observeWorkspaceLayoutPartitionReads } =
      await import('./workspace-layout-frame-observer')
    const frameObserver = vi.fn()
    const partitionReadObserver = vi.fn()
    observeWorkspaceLayoutFrames(frameObserver)
    observeWorkspaceLayoutPartitionReads(partitionReadObserver)

    try {
      await runtime.syncWindowGraph(HEADLESS_RUNTIME_WINDOW_ID, { tabs: [], leaves: [] })
      const runtimeReply = await runtime.answerLayoutWrite(async () => ({ ok: true as const }))

      expect(startedMainTerminalSurfaces(runtime)).toBeNull()
      expect(runtimeReply).toEqual({ ok: true, frameSeq: 0 })
      // WorkspaceLayoutStream is the sole subscriber of onWorkspaceSessionOperationEnded.
      expect(onWorkspaceSessionOperationEnded).not.toHaveBeenCalled()
      expect(frameObserver).not.toHaveBeenCalled()
      expect(partitionReadObserver).not.toHaveBeenCalled()
    } finally {
      observeWorkspaceLayoutFrames(null)
      observeWorkspaceLayoutPartitionReads(null)
    }
  })
})
