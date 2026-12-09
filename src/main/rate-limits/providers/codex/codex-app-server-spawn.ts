import type { NetworkProxySettings } from '../../../../shared/network/network-proxy'
import { buildConfiguredProxyEnv } from '../../../../shared/network/network-proxy'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { withCliRuntimeOnPath } from '../../../../shared/shell/command-resolution/node-cli-command-resolution'
import { quotePosixShell } from '../../../../shared/shell/launch/shell-argument-quoting'
import {
  buildWslExecArgs,
  buildWslLoginShellCommand
} from '../../../../shared/shell/wsl/wsl-login-shell-command'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { terminateCodexProbeChild } from '../../../codex-cli/codex-probe-termination'
import { CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS } from '../../../codex-cli/codex-read-only-app-server-args'
import { resolveCodexCommand } from '../../../codex-cli/command'
import {
  getHiddenProbeWslCwdSetupCommands,
  recoverHiddenProbeCwd,
  resolveHiddenProbeCwd
} from '../../../lib/hidden-probe-cwd'
import { spawnProcessOnWorkerThread } from '../../../worker-thread-child-process/worker-thread-child-process'
import { resolveWslInteropSpawnCwd } from '../../../wsl/execution/wsl-interop-spawn-directory'
import type { CodexRpcRateLimitChild } from './codex-rpc-rate-limit-probe'

const WSL_RPC_TIMEOUT_MS = 25_000
const RPC_INIT_TIMEOUT_MS = 30_000
const WSL_RPC_INIT_TIMEOUT_MS = 40_000

function buildWslCodexCommand(
  codexHomePath: string,
  args: string[]
): { command: string; args: string[] } | null {
  const wslInfo = parseWslUncPath(codexHomePath)
  if (process.platform !== 'win32' || !wslInfo) {
    return null
  }
  const setupCommands = [
    ...getHiddenProbeWslCwdSetupCommands(),
    `export CODEX_HOME=${quotePosixShell(wslInfo.linuxPath)}`
  ].join(' && ')
  const execSuffix = `${args.map(quotePosixShell).join(' ')} <&3 >&4 3<&- 4>&-`
  const loginShellCommand = buildWslLoginShellCommand(
    [setupCommands, `exec codex ${execSuffix}`].join(' && ')
  )
  const command = [
    'exec 3<&0',
    'exec 4>&1',
    'exec </dev/null',
    'exec >/dev/null',
    loginShellCommand
  ].join('\n')
  return {
    command: windowsSystem32Binary('wsl.exe'),
    args: buildWslExecArgs(wslInfo.distro, ['sh', '-c', command])
  }
}

function processEnvWithoutCodexHome(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  delete env.CODEX_HOME
  return env
}

export async function runCodexAppServerProbe<T>(
  options: {
    codexHomePath?: string | null
    networkProxySettings?: NetworkProxySettings
    signal?: AbortSignal
    rpcTimeoutMs: number
  },
  run: (ctx: {
    child: CodexRpcRateLimitChild
    codexCommand: string
    initTimeoutMs: number
    rpcTimeoutMs: number
    onSpawnError: (error: Error) => void
    terminate: () => Promise<void>
  }) => Promise<T>
): Promise<T> {
  const codexArgs = [...CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS]
  const codexHomePath = options.codexHomePath
  const wslCodex = codexHomePath ? buildWslCodexCommand(codexHomePath, codexArgs) : null
  const codexCommand = wslCodex ? 'codex' : resolveCodexCommand()
  const env = withCliRuntimeOnPath(codexCommand, {
    ...(wslCodex ? processEnvWithoutCodexHome() : process.env),
    // WSL probes keep the guest's own proxy env; a Windows proxy address may not resolve there.
    ...(wslCodex ? {} : buildConfiguredProxyEnv(options.networkProxySettings)),
    ...(codexHomePath && !wslCodex ? { CODEX_HOME: codexHomePath } : {})
  })
  const runOnce = async (cwd: string | undefined) => {
    let spawnError: Error | null = null
    // Worker spawn avoids cold Windows process-creation stalls (#27362); bare npm shims stay visible to spawnProcess.
    const child = spawnProcessOnWorkerThread({
      program: wslCodex ? wslCodex.command : codexCommand,
      args: wslCodex ? wslCodex.args : codexArgs,
      // wsl.exe holds cwd busy for ~60s; keep probes outside profile folders (#29845).
      cwd,
      env
    })
    try {
      const result = await run({
        child,
        codexCommand,
        initTimeoutMs: wslCodex ? WSL_RPC_INIT_TIMEOUT_MS : RPC_INIT_TIMEOUT_MS,
        rpcTimeoutMs: wslCodex ? WSL_RPC_TIMEOUT_MS : options.rpcTimeoutMs,
        onSpawnError: (error) => (spawnError ??= error),
        terminate: () => terminateCodexProbeChild(child)
      })
      return { ok: true as const, result, spawnError }
    } catch (error) {
      return { ok: false as const, error, spawnError }
    }
  }
  const cwd = wslCodex ? resolveWslInteropSpawnCwd() : resolveHiddenProbeCwd()
  const first = await runOnce(cwd)
  const recoveredCwd =
    !wslCodex && !options.signal?.aborted && first.spawnError
      ? await recoverHiddenProbeCwd(cwd, first.spawnError)
      : null
  const final = recoveredCwd !== null ? await runOnce(recoveredCwd) : first
  if (!final.ok) {
    throw final.error
  }
  return final.result
}
