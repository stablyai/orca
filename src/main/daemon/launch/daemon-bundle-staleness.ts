import { readFile } from 'node:fs/promises'
import { getDaemonPidPath } from './daemon-spawner'
import { readVerifiedDaemonPid } from '../endpoint/identity/daemon-pid-identity'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import type { DaemonClient } from '../transport/client/daemon-client'
import type { ShutdownIfIdleResult } from '../protocol/daemon-rpc-contract'

let cachedDaemonBundleStaleness: {
  key: string
  pending: Promise<boolean | null>
} | null = null

export async function isDaemonStaleForCurrentBundle(
  runtimeDir: string,
  socketPath: string,
  tokenPath: string,
  currentAppVersion: string,
  protocolVersion = PROTOCOL_VERSION
): Promise<boolean> {
  let cacheKey: string | null = null
  try {
    cacheKey = JSON.stringify([
      runtimeDir,
      socketPath,
      tokenPath,
      currentAppVersion,
      protocolVersion,
      await readFile(getDaemonPidPath(runtimeDir, protocolVersion), 'utf8')
    ])
  } catch {
    // Retry the verified read below so a transient PID-file race does not become sticky.
  }

  if (cacheKey && cachedDaemonBundleStaleness?.key === cacheKey) {
    return (await cachedDaemonBundleStaleness.pending) ?? false
  }

  const pending = (async (): Promise<boolean | null> => {
    const parsedPid = await readVerifiedDaemonPid(
      runtimeDir,
      socketPath,
      tokenPath,
      protocolVersion
    )
    if (!parsedPid) {
      return null
    }

    if (parsedPid.appVersion !== null) {
      return parsedPid.appVersion !== currentAppVersion
    }

    // Replace legacy daemons without build metadata; archive mtimes cannot prove native-module freshness.
    return true
  })()
  if (cacheKey) {
    cachedDaemonBundleStaleness = { key: cacheKey, pending }
  }
  const stale = await pending
  if (
    stale === null &&
    cachedDaemonBundleStaleness?.key === cacheKey &&
    cachedDaemonBundleStaleness.pending === pending
  ) {
    cachedDaemonBundleStaleness = null
  }
  return stale ?? false
}

export async function requestStaleBundleRetirement(options: {
  client: DaemonClient
  runtimeDir: string
  socketPath: string
  tokenPath: string
  protocolVersion: number
  currentVersion: string
  ensureConnected: () => Promise<void>
  hasLiveSessions: () => boolean
}): Promise<'preserved' | 'retiring' | 'unverifiable'> {
  const { client, runtimeDir, socketPath, tokenPath, protocolVersion, currentVersion } = options
  const appVersion = client.getDaemonIdentity()?.appVersion
  const stale =
    appVersion === undefined
      ? await isDaemonStaleForCurrentBundle(
          runtimeDir,
          socketPath,
          tokenPath,
          currentVersion,
          protocolVersion
        )
      : appVersion !== currentVersion
  if (!stale) {
    return 'preserved'
  }

  try {
    await options.ensureConnected()
    if (options.hasLiveSessions() || client.getDaemonIdentity()?.appVersion === currentVersion) {
      return 'preserved'
    }
    const result = await client.request<ShutdownIfIdleResult>('shutdownIfIdle', undefined)
    return result.retiring ? 'retiring' : 'preserved'
  } catch {
    // The reply can disappear after the host has started shutting down.
    return 'unverifiable'
  }
}
