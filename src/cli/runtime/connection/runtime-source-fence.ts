import type { RuntimeMetadata } from '../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { isSameUserDataPath } from '../../../shared/remote-runtime/serve-supervisor/serve-user-data-path'
import {
  readRuntimeSourceStamp,
  type RuntimeSourceStamp
} from '../../../shared/remote-runtime/host-catalog/runtime-source-env'
import type {
  ExpectedRuntimeSource,
  RuntimeRpcResponse
} from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { getDefaultUserDataPath, getPlatformUserDataPath } from '../profile/metadata'
import { isWindowsAbsolutePathLike } from '../../../shared/file-access/cross-platform-path'
import { sendRequest } from './transport'
import { RuntimeClientError } from './types'

type StatusProbe = (metadata: RuntimeMetadata) => Promise<RuntimeRpcResponse<RuntimeStatus>>

/** A different nondefault profile opts out of the inherited runtime fence. */
export function resolveFencedRuntimeSource(
  stamp: RuntimeSourceStamp | null,
  userDataPath: string,
  platformDefaultPath: string | null,
  platform: NodeJS.Platform = process.platform
): RuntimeSourceStamp | null {
  // A Windows-stamped pane's WSL child cannot reach that runtime from a guest CLI; its own Orca is another one.
  if (stamp?.profilePath && platform !== 'win32' && isWindowsAbsolutePathLike(stamp.profilePath)) {
    return null
  }
  if (!stamp?.profilePath || isSameUserDataPath(userDataPath, stamp.profilePath)) {
    return stamp
  }
  // Fence unpinned terminals falling back to the platform default.
  return platformDefaultPath !== null && isSameUserDataPath(userDataPath, platformDefaultPath)
    ? stamp
    : null
}

/** Fence requests to their launching source, allowing new incarnations after restarts and updates. */
export class RuntimeSourceFence {
  private readonly verifiedRuntimeIds = new Set<string>()

  constructor(
    private readonly expected: RuntimeSourceStamp | null,
    private readonly probe: StatusProbe
  ) {
    if (expected) {
      this.verifiedRuntimeIds.add(expected.incarnation)
    }
  }

  /** Rejects a changed runtime before probing and reconciles explicit and inherited profile pins. */
  async check(
    metadata: RuntimeMetadata,
    method: string,
    pinnedSource?: ExpectedRuntimeSource
  ): Promise<ExpectedRuntimeSource | undefined> {
    if (pinnedSource && metadata.runtimeId !== pinnedSource.runtimeId) {
      throw new RuntimeClientError(
        'runtime_source_mismatch',
        'The pinned runtime changed. Nothing was sent.'
      )
    }
    const inheritedSource = await this.checkLaunchingSource(metadata, method)
    if (pinnedSource && inheritedSource && pinnedSource.sourceId !== inheritedSource.sourceId) {
      throw new RuntimeClientError(
        'runtime_source_mismatch',
        'The pinned profile differs from the launching profile. Nothing was sent.'
      )
    }
    return pinnedSource ?? inheritedSource
  }

  /** Verifies uncached runtime incarnations still serve the launching profile before admitting them. */
  private async checkLaunchingSource(
    metadata: RuntimeMetadata,
    method: string
  ): Promise<ExpectedRuntimeSource | undefined> {
    // status.get is the read-only probe itself.
    if (!this.expected || method === 'status.get') {
      return undefined
    }
    const expectation = { sourceId: this.expected.sourceId, runtimeId: metadata.runtimeId }
    if (this.verifiedRuntimeIds.has(metadata.runtimeId)) {
      return expectation
    }
    // The transport verifies that this response came from metadata’s runtime.
    const response = await this.probe(metadata)
    if (response.ok === false) {
      throw new RuntimeClientError(
        'runtime_source_unverifiable',
        `Could not confirm that the running Orca is the one that launched this terminal: ${response.error.message}`
      )
    }
    const sourceId = response.result.hostDescriptor?.installationId
    if (!sourceId) {
      throw new RuntimeClientError(
        'runtime_source_unverifiable',
        'The running Orca does not report which profile it serves, so this terminal cannot confirm it is the Orca that launched it. Nothing was sent. Open a new terminal from the Orca you want to control.'
      )
    }
    if (sourceId !== this.expected.sourceId) {
      throw new RuntimeClientError(
        'runtime_source_mismatch',
        'The running Orca is not the one that launched this terminal (another profile or instance took over its runtime record). Nothing was sent. Open a new terminal from the Orca you want to control.'
      )
    }
    this.verifiedRuntimeIds.add(metadata.runtimeId)
    return expectation
  }
}

function resolveEnvRuntimeSource(
  env: Readonly<Record<string, string | undefined>>,
  userDataPath: string,
  platform: NodeJS.Platform = process.platform
): RuntimeSourceStamp | null {
  let platformDefaultPath: string | null = null
  try {
    platformDefaultPath = getPlatformUserDataPath()
  } catch {
    // Without a platform default, no terminal can fall back to it.
  }
  return resolveFencedRuntimeSource(
    readRuntimeSourceStamp(env),
    userDataPath,
    platformDefaultPath,
    platform
  )
}

/** A terminal launched by another profile carries workspace ids that this runtime never issued. */
export function isLaunchedByAnotherRuntime(
  env: Readonly<Record<string, string | undefined>>,
  userDataPath: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  const stamp = readRuntimeSourceStamp(env)
  if (!stamp) {
    return false
  }
  if (stamp.profilePath) {
    if (platform !== 'win32' && isWindowsAbsolutePathLike(stamp.profilePath)) {
      return true
    }
    return !isSameUserDataPath(userDataPath, stamp.profilePath)
  }
  return resolveEnvRuntimeSource(env, userDataPath, platform) === null
}

let foreignTerminalHandleDropped = false

/** True once this run dropped another runtime's handle, so errors must not blame an env filter. */
export function wasForeignTerminalHandleDropped(): boolean {
  return foreignTerminalHandleDropped
}

/** Another runtime's handle names no terminal here; dropping it lets callers fall back to cwd inference. */
export function dropForeignTerminalHandle(
  env: Record<string, string | undefined>,
  resolveUserDataPath: () => string = getDefaultUserDataPath,
  platform: NodeJS.Platform = process.platform
): void {
  if (!env.ORCA_TERMINAL_HANDLE) {
    return
  }
  let userDataPath: string
  try {
    userDataPath = resolveUserDataPath()
  } catch {
    // An unresolvable profile is reported by the client that needs it, not by every command here.
    return
  }
  if (isLaunchedByAnotherRuntime(env, userDataPath, platform)) {
    delete env.ORCA_TERMINAL_HANDLE
    foreignTerminalHandleDropped = true
  }
}

export function createRuntimeSourceFence(
  env: Readonly<Record<string, string | undefined>>,
  userDataPath: string,
  probeTimeoutMs: number
): RuntimeSourceFence {
  return new RuntimeSourceFence(resolveEnvRuntimeSource(env, userDataPath), (metadata) =>
    sendRequest<RuntimeStatus>(metadata, 'status.get', undefined, probeTimeoutMs)
  )
}
