import { assertWslUncPathRunning } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { runWslGuestNodeHelper } from '../../../wsl/execution/wsl-guest-node-helper'
import { WSL_CODEX_ACCOUNT_HISTORY_HELPER_FILENAME } from '../../../../shared/remote-runtime/orcad-distribution/remote-bundle-artifacts'
import { runProcess } from '@orca/process-host'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import {
  buildWslCodexAppServerArgs,
  buildWslCodexIdentityProbe,
  WSL_CODEX_AVAILABILITY_TIMEOUT_MS
} from '../../../codex-cli/wsl-codex-command'
import type { CodexHookTrustGrantRequest } from '../../app-server/codex-app-server-client'
import {
  binaryStampsMatch,
  readCodexTrustGrantLedgerHome,
  type CodexTrustGrantBinaryStamp,
  type CodexTrustGrantLedgerHome
} from './codex-trust-grant-ledger'
import { resolveWslInteropSpawnCwd } from '../../../wsl/execution/wsl-interop-spawn-directory'

// Allow cold-distro and login-shell startup while bounding launch preparation.
const WSL_GRANT_TIMEOUT_MS = 30_000

/** Only WSL runs a grant session; native homes approve with the hash Codex lists. */
export type CodexTrustGrantHost = { kind: 'wsl'; distro: string; linuxRuntimeHome: string }

export async function isWslCodexBackfillIdle(host: CodexTrustGrantHost): Promise<boolean> {
  // SQLite uses the distro's filesystem locks, which the Windows UNC view cannot provide.
  const state = await runWslGuestNodeHelper({
    distro: host.distro,
    helperFilename: WSL_CODEX_ACCOUNT_HISTORY_HELPER_FILENAME,
    helperLabel: 'Codex account history',
    helperArgs: ['backfill-state', host.linuxRuntimeHome],
    timeoutMs: WSL_CODEX_AVAILABILITY_TIMEOUT_MS,
    signal: AbortSignal.timeout(WSL_CODEX_AVAILABILITY_TIMEOUT_MS),
    requireRunning: () => assertWslUncPathRunning('', host.distro, { allowUserAct: false })
  })
  return state === 'not-pending'
}

type CodexTrustGrantRequestInput = {
  runtimeHomePath: string
  managedCommand: string
  expectedTrustKeys: string[]
}

export type ResolvedCodexTrustGrantHost = {
  binaryStamp: CodexTrustGrantBinaryStamp | null
  buildRequest: (input: CodexTrustGrantRequestInput) => CodexHookTrustGrantRequest
}

export async function resolveCodexTrustGrantHost(
  host: CodexTrustGrantHost
): Promise<ResolvedCodexTrustGrantHost> {
  await assertWslUncPathRunning('', host.distro, { allowUserAct: false })
  return {
    binaryStamp: await buildWslCodexBinaryStamp(host.distro),
    buildRequest: (input) => ({
      invocation: {
        command: windowsSystem32Binary('wsl.exe'),
        // The guest resolves codex; a host CLI path cannot identify it.
        cliPath: null,
        args: buildWslCodexAppServerArgs(host.distro, host.linuxRuntimeHome),
        timeoutMs: WSL_GRANT_TIMEOUT_MS
      },
      hooksListCwd: host.linuxRuntimeHome,
      expectedTrustKeys: input.expectedTrustKeys,
      managedCommand: input.managedCommand
    })
  }
}

async function buildWslCodexBinaryStamp(
  distro: string
): Promise<CodexTrustGrantBinaryStamp | null> {
  try {
    // Resolve the guest CLI path and version without requiring UNC access.
    const probe = buildWslCodexIdentityProbe(distro)
    const result = await runProcess({
      program: windowsSystem32Binary('wsl.exe'),
      args: probe.args,
      cwd: resolveWslInteropSpawnCwd(),
      timeoutMs: WSL_CODEX_AVAILABILITY_TIMEOUT_MS
    })
    if (result.code !== 0 || result.timedOut) {
      return null
    }
    // Strip login-shell banners before parsing positional identity fields.
    const output = probe.readStdout(result.stdout)
    if (output === null) {
      return null
    }
    const lineBreak = output.indexOf('\n')
    const path = lineBreak === -1 ? '' : output.slice(0, lineBreak).trim()
    const version = lineBreak === -1 ? '' : output.slice(lineBreak + 1).trim()
    return path && version ? { kind: 'wsl', distro, path, version } : null
  } catch {
    return null
  }
}

export async function readCodexTrustGrantLedgerHomeMatchingStamp(
  runtimeHomePath: string,
  currentStamp: CodexTrustGrantBinaryStamp | null
): Promise<CodexTrustGrantLedgerHome | null> {
  const home = await readCodexTrustGrantLedgerHome(runtimeHomePath)
  return home && binaryStampsMatch(home.binary, currentStamp) ? home : null
}
