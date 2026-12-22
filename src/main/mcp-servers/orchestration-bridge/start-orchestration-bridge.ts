import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

/** Off by default; returns the uninstall, or null when this run of Orca has no bridge. */
export async function startOrchestrationBridge(options: {
  flag: string | undefined
  /** A headless serve has no window for the person's approval. */
  isServeMode: boolean
  runtime: OrcaRuntimeService | null | undefined
  userDataPath: string
  workspacesRoot: () => string
}): Promise<(() => void) | null> {
  const { flag, isServeMode, runtime, ...paths } = options
  if (flag !== '1' || isServeMode || !runtime) {
    return null
  }
  try {
    const { installOrchestrationBridge } = await import('./install-orchestration-bridge')
    return installOrchestrationBridge({ runtime, ...paths })
  } catch (error) {
    console.warn('[orchestration-bridge] Orca started without the bridge', error)
    return null
  }
}
