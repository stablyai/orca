import { runProcess } from '@orca/process-host'
import type {
  AiMemoryProviderConfig,
  AiMemorySetupAction
} from '../../../shared/ai-memory/ai-memory-types'
import {
  detectAkitaBinaryPath,
  detectAkitaServerUrl,
  getDefaultAkitaDataDir,
  runAkitaCli
} from './akita-ai-memory-cli'

const INSTALL_TIMEOUT_MS = 180_000
const SETUP_TIMEOUT_MS = 120_000

const WINDOWS_INSTALL_CMD =
  '$ErrorActionPreference = "Stop"; $script = Invoke-RestMethod https://github.com/akitaonrails/ai-memory/releases/latest/download/install.ps1; Invoke-Expression $script'
const UNIX_INSTALL_CMD =
  'set -e; tmp=$(mktemp); trap "rm -f \\"$tmp\\"" EXIT; curl -fsSL https://github.com/akitaonrails/ai-memory/releases/latest/download/install.sh -o "$tmp"; sh "$tmp"'

export type AkitaSetupExecutionResult = {
  ok: boolean
  action: AiMemorySetupAction
  message: string
  output?: string
  detectedConfig?: Partial<AiMemoryProviderConfig>
}

async function runOfficialInstaller(): Promise<{ ok: boolean; output: string; error?: string }> {
  const spec =
    process.platform === 'win32'
      ? {
          program: 'powershell.exe',
          args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', WINDOWS_INSTALL_CMD],
          timeoutMs: INSTALL_TIMEOUT_MS
        }
      : {
          program: 'sh',
          args: ['-c', UNIX_INSTALL_CMD],
          timeoutMs: INSTALL_TIMEOUT_MS
        }

  try {
    const result = await runProcess(spec, 'tail')
    const output = [result.stdout.trim(), result.stderr.trim()].filter(Boolean).join('\n')
    const ok = result.code === 0 && !result.timedOut
    return {
      ok,
      output,
      error: ok
        ? undefined
        : result.timedOut
          ? 'Installer timed out.'
          : `Installer exited with code ${result.code ?? 'unknown'}.`
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    return { ok: false, output: msg, error: msg }
  }
}

export async function runAkitaSetup(
  config: AiMemoryProviderConfig,
  action: AiMemorySetupAction
): Promise<AkitaSetupExecutionResult> {
  const logs: string[] = []
  const dataDir = config.dataDir.trim() || getDefaultAkitaDataDir()
  const didInstall = action === 'install' || action === 'install-and-setup'

  if (didInstall) {
    const installRes = await runOfficialInstaller()
    if (installRes.output) {
      logs.push(installRes.output)
    }
    if (!installRes.ok) {
      return {
        ok: false,
        action,
        message: installRes.error ?? 'Failed to install AI Memory binary.',
        output: logs.join('\n\n')
      }
    }
  }

  // Preserve an explicitly configured binary path for `setup`; only re-detect after install or when blank.
  const configuredBinary = config.binaryPath.trim()
  const resolvedBinary =
    didInstall || !configuredBinary ? await detectAkitaBinaryPath(dataDir) : configuredBinary
  const effectiveConfig: AiMemoryProviderConfig = {
    ...config,
    dataDir,
    binaryPath: resolvedBinary
  }

  if (action === 'setup' || action === 'install-and-setup') {
    const setupRes = await runAkitaCli(effectiveConfig, ['setup', '--yes'], {
      timeoutMs: SETUP_TIMEOUT_MS
    })
    const setupOutput = [setupRes.stdout, setupRes.stderr].filter(Boolean).join('\n')
    if (setupOutput) {
      logs.push(setupOutput)
    }
    if (!setupRes.ok) {
      return {
        ok: false,
        action,
        message: setupRes.stderr || 'ai-memory setup failed.',
        output: logs.join('\n\n')
      }
    }
  }

  const detectedServerUrl = await detectAkitaServerUrl(dataDir)
  const message =
    action === 'install'
      ? 'AI Memory binary installed.'
      : action === 'setup'
        ? 'AI Memory setup completed.'
        : 'AI Memory installed and configured.'

  return {
    ok: true,
    action,
    message,
    output: logs.join('\n\n') || undefined,
    detectedConfig: {
      dataDir,
      binaryPath: resolvedBinary,
      serverUrl: detectedServerUrl
    }
  }
}
