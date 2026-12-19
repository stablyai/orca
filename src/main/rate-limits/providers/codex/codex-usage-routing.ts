import { join, win32 } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { readNodeFileWithinLimit } from '../../../../shared/file-content/node-bounded-file-reader'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import {
  fetchBackendUsage,
  supplementBackendMetadata,
  tryReadSystemDefaultCodexViaRpc
} from './codex-app-server-spawn'
import { isManagedHostCodexHome } from './codex-rpc-proxy-env'
import { getCodexHomePath, readCodexBackendFile } from './codex-backend-auth'
import { readCodexBackendOnlyUsage } from './codex-backend-only-usage'
import type { CodexRateLimitFetchOptions } from './codex-rate-limit-fetch-options'
import { abortedCodexRateLimitResult } from './codex-rate-limit-fetch-result'
import { codexUnavailable } from './codex-rate-limit-unavailable'

const CONFIG_TIMEOUT_MS = 1_500
const MAX_CONFIG_BYTES = 256 * 1024

async function readUsageConfig(path: string, signal: AbortSignal) {
  const text = await readCodexBackendFile(path, signal, async (file) => {
    const { buffer } = await readNodeFileWithinLimit(file, MAX_CONFIG_BYTES, {
      regularFileOnly: true
    })
    return buffer.toString('utf8')
  })
  return parseToml(text.replace(/^\uFEFF/, ''), {
    maxDepth: 32,
    unsafeKeyBehaviour: 'drop'
  })
}

export async function systemDefaultUsesKeyring(
  home = getCodexHomePath(),
  signal?: AbortSignal
): Promise<boolean | undefined> {
  if (parseWslUncPath(home) || isManagedHostCodexHome(home)) {
    return false
  }
  try {
    const config = await readUsageConfig(
      join(home, 'config.toml'),
      abortSignalWithTimeout(signal, CONFIG_TIMEOUT_MS)
    )
    return (
      config.cli_auth_credentials_store === 'keyring' ||
      config.cli_auth_credentials_store === 'auto'
    )
  } catch (error) {
    return isDefinitiveAbsence(error) ? false : undefined
  }
}

async function configNeedsRpc(path: string, signal: AbortSignal): Promise<boolean> {
  try {
    const config = await readUsageConfig(path, signal)
    const url = config.chatgpt_base_url
    return (
      config.profile !== undefined ||
      (url !== undefined &&
        url !== 'https://chatgpt.com/backend-api/' &&
        url !== 'https://chatgpt.com/backend-api')
    )
  } catch (error) {
    // An unreadable configuration cannot confirm the direct endpoint.
    return !isDefinitiveAbsence(error)
  }
}

async function codexUsageConfigNeedsRpc(options?: CodexRateLimitFetchOptions): Promise<boolean> {
  const home = getCodexHomePath(options?.codexHomePath)
  if (parseWslUncPath(home)) {
    return true
  }
  const systemFiles = ['config.toml', 'requirements.toml']
  const systemPaths =
    process.platform === 'win32'
      ? systemFiles.map((file) =>
          win32.join(process.env.ProgramData ?? 'C:\\ProgramData', 'OpenAI', 'Codex', file)
        )
      : [...systemFiles, 'managed_config.toml'].map((file) => join('/etc/codex', file))
  const signal = abortSignalWithTimeout(options?.signal, CONFIG_TIMEOUT_MS)
  const overrides = await Promise.all(
    [join(home, 'config.toml'), ...systemPaths].map((path) => configNeedsRpc(path, signal))
  )
  return overrides.some(Boolean)
}

export async function readUnselectedSystemDefaultCodexUsage(
  options: CodexRateLimitFetchOptions,
  readViaRpc: (
    options: CodexRateLimitFetchOptions,
    canRunLockedAttempt?: () => Promise<boolean>
  ) => Promise<ProviderRateLimits | null>
): Promise<ProviderRateLimits> {
  const rpcFirst = await codexUsageConfigNeedsRpc(options)
  if (options.signal?.aborted) {
    return abortedCodexRateLimitResult()
  }
  const rpcResult = rpcFirst
    ? await tryReadSystemDefaultCodexViaRpc(options, readViaRpc, supplementBackendMetadata)
    : null
  return (
    rpcResult ??
    (await fetchBackendUsage(options, readCodexBackendOnlyUsage)) ??
    codexUnavailable('Codex usage is unavailable', 'error')
  )
}
