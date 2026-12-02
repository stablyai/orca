import { join } from 'node:path'
import {
  recoverGuardedFileAsync,
  writeGuardedFileAsync
} from '../../../filesystem/guarded-file-publication-async'
import { runExclusivelyForCodexTrustConfig } from '../../trust/toml/codex-trust-config-mutation-queue'
import { observeAgentStateFileAsync } from '../codex-path-observation'
import { codexDaemonSocketPathExceedsLimitAsync } from '../shared-server/codex-daemon-socket-path-guard'
import { applyMeasuredRuntimeOwnedConfig } from './codex-config-runtime-owned-values'

export function ensureCodexDaemonSocketGuard(runtimeHomePath: string): Promise<void> {
  const path = join(runtimeHomePath, 'config.toml')
  return runExclusivelyForCodexTrustConfig(path, async (target) => {
    try {
      let observation = await observeAgentStateFileAsync(target)
      if (observation.kind === 'absent') {
        await recoverGuardedFileAsync(target)
        observation = await observeAgentStateFileAsync(target)
      }
      if (observation.kind !== 'indeterminate') {
        await writeCodexDaemonSocketGuard(
          runtimeHomePath,
          observation.kind === 'present' ? observation.value : null
        )
      }
    } catch (error) {
      console.warn('[codex-config] Failed to apply the Codex daemon socket guard:', error)
    }
  })
}

export async function writeCodexDaemonSocketGuard(
  runtimeHomePath: string,
  runtimeConfig: string | null
): Promise<string | null> {
  const measured = await codexDaemonSocketPathExceedsLimitAsync(runtimeHomePath)
  const guarded = applyMeasuredRuntimeOwnedConfig(
    runtimeConfig ?? '',
    runtimeHomePath,
    runtimeConfig,
    measured
  )
  if (guarded !== (runtimeConfig ?? '')) {
    if (await publishRuntimeConfig(join(runtimeHomePath, 'config.toml'), runtimeConfig, guarded)) {
      return guarded
    }
  }
  return runtimeConfig
}

export async function publishRuntimeConfig(
  path: string,
  expectedRaw: string | null,
  text: string
): Promise<boolean> {
  // Mirrored MCP environment tokens require owner-only writes.
  return runExclusivelyForCodexTrustConfig(path, (target) =>
    writeGuardedFileAsync(target, expectedRaw, text, 0o600)
  )
}
