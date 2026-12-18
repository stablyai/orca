import { posix } from 'node:path'
import { getAgentModelProbeSpec } from '../../../../shared/agent-session/options/model-catalog/agent-model-probe-spec'
import { InFlightPromiseDedupe } from '../../../../shared/concurrency/in-flight-promise-dedupe'
import { isWindowsAbsolutePathLike } from '../../../../shared/file-access/cross-platform-path'
import {
  getSshProviderAuthority,
  isCurrentSshProviderAuthority,
  registerSshProviderRequestAbort
} from '../../../ssh/connection/authority/ssh-provider-authority'
import { detectRemoteHostPlatform } from '../../../ssh/remote-host/ssh-remote-platform-detection'
import { buildSshLoginShellCommand } from '../../../ssh/remote-exec/ssh-login-shell-command'
import { wrapRemoteCommandForPosixShell } from '../../../ssh/remote-exec/ssh-posix-command-wrapper'
import { buildDoubaoModelProbeCommand } from '../../../ssh/remote-exec/doubao-model-probe-command'
import { execCommand, isSshCommandExitError } from '../../../ssh/remote-exec/remote-exec-command'
import { fingerprintRuntimeSshTarget } from '../../../ssh/runtime-access/runtime-ssh-target-fingerprint'
import {
  getSshTargetRegistryStore,
  getSshConnectionManager
} from '../../../ssh/targets/ssh-target-registry'
import {
  isManagedOrcadSshTarget,
  isRuntimeOwnedSshTarget
} from '../../../ssh/targets/ssh-target-runtime-ownership'
import { MAX_SOURCE_CONTROL_AGENT_OUTPUT_BYTES } from '../../../text-generation/execution/source-control-generation-limits'
import {
  finalizeModelDiscoveryOutput,
  planModelDiscovery
} from '../../../text-generation/models/commit-message-model-discovery-policy'
import type { DiscoverCommitMessageModelsResult } from '../../../text-generation/source-control-text-generation-types'

const inFlight = new InFlightPromiseDedupe<DiscoverCommitMessageModelsResult>()
const disconnected = 'Reconnect to the SSH host to discover its Doubao models.'

export async function discoverDoubaoSshModels(
  connectionId: string,
  worktreePath: string,
  commandOverride: string | undefined,
  agentEnv: Record<string, string>
): Promise<DiscoverCommitMessageModelsResult> {
  const connection = getSshConnectionManager()?.getConnection(connectionId)
  if (!connection) {
    return { success: false, error: disconnected }
  }
  const target = connection.getTarget()
  if (isManagedOrcadSshTarget(target) || isRuntimeOwnedSshTarget(target)) {
    return {
      success: false,
      error: 'Select the Orca server that owns this SSH host to discover its Doubao models.'
    }
  }
  const registration = fingerprintRuntimeSshTarget(target)
  const generation = connection.getConnectGeneration()
  const authority = getSshProviderAuthority(connectionId)
  const current = (): boolean => {
    const stored = getSshTargetRegistryStore()?.getTarget(connectionId)
    return Boolean(
      stored &&
      stored.id === target.id &&
      !isManagedOrcadSshTarget(stored) &&
      !isRuntimeOwnedSshTarget(stored) &&
      stored.generation === target.generation &&
      fingerprintRuntimeSshTarget(stored) === registration &&
      getSshConnectionManager()?.getConnection(connectionId) === connection &&
      connection.getState().status === 'connected' &&
      connection.getConnectGeneration() === generation &&
      isCurrentSshProviderAuthority(authority)
    )
  }
  if (!current()) {
    return { success: false, error: disconnected }
  }
  return inFlight.run(
    JSON.stringify([authority, registration, generation, worktreePath, commandOverride, agentEnv]),
    async () => {
      if (!current()) {
        return { success: false, error: disconnected }
      }
      const controller = new AbortController()
      const unregister = registerSshProviderRequestAbort(authority, controller)
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)])
      const options = { signal, maxOutputBytes: MAX_SOURCE_CONTROL_AGENT_OUTPUT_BYTES }
      try {
        const os =
          connection.getState().remotePlatform ??
          (await detectRemoteHostPlatform(connection, { signal }))?.os
        if (
          !os ||
          !(os === 'win32'
            ? isWindowsAbsolutePathLike(worktreePath)
            : posix.isAbsolute(worktreePath)) ||
          worktreePath.includes('\0')
        ) {
          return {
            success: false,
            error: 'Could not determine the remote workspace path or platform.'
          }
        }
        if (!current()) {
          return { success: false, error: disconnected }
        }
        const spec = getAgentModelProbeSpec('doubao')!
        const planned = planModelDiscovery(
          spec,
          os === 'win32' ? commandOverride?.trim().replace(/^&\s+/, '') : commandOverride,
          os === 'win32' ? 'literal' : 'escape'
        )
        if (!planned.ok) {
          return { success: false, error: planned.error }
        }
        const command = buildDoubaoModelProbeCommand(os, worktreePath, {
          ...planned.plan,
          env: { ...agentEnv, ...planned.plan.env, DOUBAO_CLI_NO_UPDATE_CHECK: '1' }
        })
        let stdout: string
        if (os === 'win32') {
          stdout = await execCommand(connection, command, {
            ...options,
            wrapCommand: false
          })
        } else {
          const shell = (
            await execCommand(connection, 'printf %s "${SHELL:-/bin/sh}"', options)
          ).trim()
          if (!current()) {
            return { success: false, error: disconnected }
          }
          const probe = buildSshLoginShellCommand(
            shell,
            wrapRemoteCommandForPosixShell(command, { compress: false })
          )
          stdout = probe.readStdout(await execCommand(connection, probe.command, options)) ?? ''
        }
        if (!current()) {
          return { success: false, error: disconnected }
        }
        return finalizeModelDiscoveryOutput(spec, stdout, '', 0)
      } catch (error) {
        if (!current()) {
          return { success: false, error: disconnected }
        }
        if (isSshCommandExitError(error) && error.exitCode === 127) {
          return {
            success: false,
            unavailable: { reason: 'cliMissing' },
            error: 'The configured Doubao executable was not found on the SSH host.'
          }
        }
        return {
          success: false,
          error: signal.aborted
            ? 'Doubao model discovery on the SSH host timed out.'
            : 'Could not list Doubao models on the SSH host. Check the remote CLI and its sign-in.'
        }
      } finally {
        unregister()
      }
    }
  )
}
