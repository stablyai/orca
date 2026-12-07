import { z } from 'zod'
import { projectGroupHookOwner } from '../../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import { getSshConnectionManager } from '../../../../ssh/targets/ssh-target-registry'
import { detectRemoteHostPlatform } from '../../../../ssh/remote-host/ssh-remote-platform-detection'
import { execCommand, isSshCommandExitError } from '../../../../ssh/remote-exec/remote-exec-command'
import { runWorkspaceScript } from '../../../../workspace-hooks/hooks'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { WorkerVerification } from '../../db/worker-verification-store'
import { posixVerificationCommand, windowsVerificationCommand } from './ssh-verification-command'

const VERIFICATION_TIMEOUT_MS = 60_000
const OUTPUT_TAIL_LIMIT = 4_096
const OUTPUT_TAIL_BYTES = OUTPUT_TAIL_LIMIT * 4
const VerificationCommands = lazyZodSchema(() =>
  z.record(z.string(), z.record(z.string(), z.string().trim().min(1)))
)

export async function runWorkerVerification(
  runtime: OrcaRuntimeService,
  workspaceId: string,
  commandName: string
): Promise<WorkerVerification> {
  const failed = (outputTail: string): WorkerVerification => ({
    status: 'failed',
    exitCode: null,
    outputTail
  })
  try {
    const workspace = await runtime.resolveTerminalWorkspaceLaunchScope(
      `id:${workspaceId}`,
      undefined,
      { readOnly: true }
    )
    const folderGroup =
      workspace.folderWorkspace &&
      runtime
        .listProjectGroups()
        .find((group) => group.id === workspace.folderWorkspace?.projectGroupId)
    const repo = workspace.repo ?? (folderGroup ? projectGroupHookOwner(folderGroup) : null)
    if (!repo) {
      return failed('Verification requires a registered project on the execution host.')
    }
    const command = configuredVerificationCommand(repo.path, commandName)
    if (!command) {
      return failed(`The execution host has not configured "${commandName}" for this project.`)
    }
    const connectionId = workspace.connectionId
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
    const windows = host?.os === 'win32'
    const cwd = workspace.path
    if (!connection) {
      const projectRuntime = runtime.resolveProjectRuntimeForWorktree(workspace.id)
      if (projectRuntime?.status === 'repair-required') {
        return failed('The worker’s project runtime is unavailable.')
      }
      const result = await runWorkspaceScript('verify', command, cwd, repo, projectRuntime, {
        timeoutMs: VERIFICATION_TIMEOUT_MS,
        outputTailBytes: OUTPUT_TAIL_BYTES
      })
      return {
        status: result.success ? 'passed' : 'failed',
        exitCode: result.success ? 0 : (result.exitCode ?? null),
        outputTail: result.output.slice(-OUTPUT_TAIL_LIMIT)
      }
    }
    let stderr = ''
    try {
      const stdout = await execCommand(
        connection,
        windows
          ? windowsVerificationCommand(cwd, command, VERIFICATION_TIMEOUT_MS)
          : posixVerificationCommand(cwd, command, VERIFICATION_TIMEOUT_MS, OUTPUT_TAIL_BYTES),
        {
          // Give the host watchdog time to stop the verifier before the transport gives up.
          timeoutMs: VERIFICATION_TIMEOUT_MS + 15_000,
          wrapCommand: !windows,
          onStderr: (text) => {
            stderr = (stderr + text).slice(-OUTPUT_TAIL_LIMIT)
          }
        }
      )
      return {
        status: 'passed',
        exitCode: 0,
        outputTail: (stdout + stderr).slice(-OUTPUT_TAIL_LIMIT)
      }
    } catch (error) {
      if (isSshCommandExitError(error)) {
        return {
          status: 'failed',
          exitCode: error.exitCode,
          outputTail: [error.stdout, error.stderr]
            .filter(Boolean)
            .join('\n')
            .slice(-OUTPUT_TAIL_LIMIT)
        }
      }
      return failed('The SSH verification did not return an exit status.')
    }
  } catch {
    return failed('The worker’s workspace or verification configuration could not be read.')
  }
}

function configuredVerificationCommand(projectPath: string, name: string): string | undefined {
  // The runtime owner's launch environment is independent from task input and worker-writable files.
  const config = VerificationCommands.safeParse(
    JSON.parse(process.env.ORCA_WORKER_VERIFICATION_COMMANDS ?? '{}')
  )
  if (!config.success || !Object.hasOwn(config.data, projectPath)) {
    return undefined
  }
  const project = config.data[projectPath]
  return project && Object.hasOwn(project, name) ? project[name] : undefined
}
