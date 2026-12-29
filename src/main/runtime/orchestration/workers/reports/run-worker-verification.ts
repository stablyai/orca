import { randomUUID } from 'node:crypto'
import {
  canonicalExecutionHostId,
  getConnectionExecutionHostId,
  getRepoExecutionHostId
} from '#shared/execution-host/execution-host'
import { projectGroupHookOwner } from '#shared/workspace-setup/hooks/workspace-hook-owner'
import { stageWindowsScriptFile } from '../../../../managed-server/install/remote-windows-script-file'
import { getSshConnectionManager } from '../../../../ssh/targets/ssh-target-registry'
import { detectRemoteHostPlatform } from '../../../../ssh/remote-host/ssh-remote-platform-detection'
import {
  normalizeRemoteHome,
  validateRemoteHome
} from '../../../../ssh/remote-host/ssh-remote-platform'
import { readRemoteHomeCommand } from '../../../../ssh/remote-exec/ssh-remote-commands'
import { execCommand, isSshCommandExitError } from '../../../../ssh/remote-exec/remote-exec-command'
import { runWorkspaceScript } from '../../../../workspace-hooks/run-workspace-script'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { WorkerVerification } from '../../db/worker-verification-store'
import { posixVerificationCommand, windowsVerificationScript } from './ssh-verification-command'
import { configuredVerificationCommand } from './worker-verification-config'

const VERIFICATION_TIMEOUT_MS = 60_000
const OUTPUT_TAIL_LIMIT = 4_096
const OUTPUT_TAIL_BYTES = OUTPUT_TAIL_LIMIT * 4
type VerificationExecution =
  | WorkerVerification
  | { status: 'termination_unconfirmed'; outputTail: string }

function unconfirmed(output: string): VerificationExecution {
  return { status: 'termination_unconfirmed', outputTail: output.slice(-OUTPUT_TAIL_LIMIT) }
}

export async function runWorkerVerification(
  runtime: OrcaRuntimeService,
  workspaceId: string,
  commandName: string
): Promise<VerificationExecution> {
  const failed = (outputTail: string): WorkerVerification => ({
    status: 'failed',
    exitCode: null,
    outputTail
  })
  try {
    const workspace = await runtime.parts.catalog.resolveTerminalWorkspaceLaunchScope(
      `id:${workspaceId}`,
      undefined,
      { readOnly: true }
    )
    const { catalog, projects } = runtime.parts
    const groups = projects.projectGroups.listGroups()
    const folderGroup =
      workspace.folderWorkspace &&
      groups.find((group) => group.id === workspace.folderWorkspace?.projectGroupId)
    const repo = workspace.repo ?? (folderGroup ? projectGroupHookOwner(folderGroup) : null)
    if (!repo) {
      return failed('Verification requires a registered project on the execution host.')
    }
    const connectionId = workspace.connectionId
    const hostId = canonicalExecutionHostId(
      connectionId ? getConnectionExecutionHostId(connectionId) : getRepoExecutionHostId(repo)
    )
    const command =
      hostId &&
      configuredVerificationCommand(
        process.env.ORCA_WORKER_VERIFICATION_COMMANDS ?? '{}',
        repo,
        hostId,
        commandName,
        () => [
          ...catalog.listRepos(),
          ...groups.flatMap((group) => {
            const owner = projectGroupHookOwner(group)
            return owner ? [owner] : []
          })
        ]
      )
    if (!command) {
      return failed(
        `The execution host has no unambiguous configuration for "${commandName}" in this project.`
      )
    }
    const connection = connectionId
      ? getSshConnectionManager()?.getConnection(connectionId)
      : undefined
    if (connectionId && !connection) {
      return failed('The worker’s SSH host is unavailable.')
    }
    const host = connection ? await detectRemoteHostPlatform(connection) : null
    if (connection && !host) {
      return failed('The worker’s SSH platform could not be determined.')
    }
    const cwd = workspace.path
    if (!connection) {
      const projectRuntime = catalog.resolveProjectRuntimeForWorktree(workspace.id)
      if (projectRuntime?.status === 'repair-required') {
        return failed('The worker’s project runtime is unavailable.')
      }
      const result = await runWorkspaceScript('verify', command, cwd, repo, projectRuntime, {
        timeoutMs: VERIFICATION_TIMEOUT_MS,
        outputTailBytes: OUTPUT_TAIL_BYTES
      })
      if (result.terminationUnconfirmed) {
        return unconfirmed(result.output)
      }
      return {
        status: result.success ? 'passed' : 'failed',
        exitCode: result.success ? 0 : (result.exitCode ?? null),
        outputTail: result.output.slice(-OUTPUT_TAIL_LIMIT)
      }
    }
    const windows = host?.os === 'win32' ? host : null
    const marker = windows ? `__ORCA_VERIFIER_STOPPED_${randomUUID()}__` : undefined
    const home = windows
      ? normalizeRemoteHome(
          await execCommand(connection, readRemoteHomeCommand(windows), { wrapCommand: false }),
          windows
        )
      : undefined
    if (windows && (!home || !validateRemoteHome(home, windows))) {
      return failed('The Windows SSH user profile could not be located.')
    }
    const launch =
      windows && marker && home
        ? await stageWindowsScriptFile(
            connection,
            windows,
            windowsVerificationScript(cwd, command, VERIFICATION_TIMEOUT_MS, marker),
            home
          ).catch(() => undefined)
        : posixVerificationCommand(cwd, command, VERIFICATION_TIMEOUT_MS, OUTPUT_TAIL_BYTES)
    if (!launch) {
      return failed('The verification script could not be staged on the Windows SSH host.')
    }
    let stderr = ''
    const resultFromExit = (
      code: number,
      stdout: string,
      errors: string
    ): VerificationExecution => {
      const lines = errors.split(/\r?\n/)
      const output = [stdout, lines.filter((line) => line !== marker).join('\n')]
        .filter(Boolean)
        .join('\n')
        .trim()
        .slice(-OUTPUT_TAIL_LIMIT)
      if (marker && !lines.includes(marker)) {
        return unconfirmed(output)
      }
      return { status: code === 0 ? 'passed' : 'failed', exitCode: code, outputTail: output }
    }
    try {
      const stdout = await execCommand(connection, launch, {
        // Give the host supervisor time to stop the verifier and drain the output.
        timeoutMs: VERIFICATION_TIMEOUT_MS + 25_000,
        wrapCommand: !windows,
        onStderr: (text: string) => {
          stderr = text
        }
      })
      return resultFromExit(0, stdout, stderr)
    } catch (error) {
      return isSshCommandExitError(error)
        ? resultFromExit(error.exitCode, error.stdout, error.stderr ?? '')
        : unconfirmed('The SSH verification did not return an exit status.')
    }
  } catch {
    return failed('The worker’s workspace or verification configuration could not be read.')
  }
}
