import { isValidAppVersion } from '../../shared/app-lifecycle/identity/app-version'
import {
  isListedRemoteServer,
  redactRuntimeEnvironment
} from '../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  inspectRemoteServerUpdate,
  runRemoteServerUpdate
} from '../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import type { HandlerContext } from '../dispatch/dispatch'
import { getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { resolveEnvironment } from '../runtime/pairing/environments'
import { pairedServerUpdateTransport } from './paired-server-update-transport'

export async function updatePairedServer(context: HandlerContext): Promise<boolean> {
  const { client, flags, json } = context
  const environment = await resolveEnvironment(
    client.userDataPath,
    getRequiredStringFlag(flags, 'environment')
  )
  if (
    environment.orcadDeployment ||
    environment.connectionDependency === 'ssh-tunnel' ||
    !isListedRemoteServer(environment)
  ) {
    return false
  }
  const local = await client.call<RuntimeStatus>('status.get')
  const targetVersion = local.result.appVersion?.trim().replace(/^v/i, '')
  if (!targetVersion || !isValidAppVersion(targetVersion)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca build has no release version to install on the paired server.'
    )
  }
  const update = pairedServerUpdateTransport(
    client.userDataPath,
    environment,
    targetVersion,
    flags.get('force') === true && flags.get('yes') === true
  )
  let status: RuntimeStatus | undefined
  const transport = {
    ...update.transport,
    getRuntimeStatus: async (...args: Parameters<typeof update.transport.getRuntimeStatus>) => {
      const answer = await update.transport.getRuntimeStatus(...args)
      status ??= answer
      return answer
    }
  }
  const entry = await inspectRemoteServerUpdate(
    redactRuntimeEnvironment(environment),
    targetVersion,
    transport
  )
  if (entry.phase === 'current') {
    printResult(
      { ...local, result: { ...entry, outcome: 'already-current' } },
      json,
      () => `${environment.name} already runs ${entry.currentVersion}.`
    )
    return true
  }
  if (entry.phase !== 'available' || !status) {
    throw new RuntimeClientError(
      'remote_server_update_unavailable',
      entry.error ??
        `This server requires a manual update (${entry.support?.reason ?? entry.phase}).`,
      entry
    )
  }
  update.pin(status)
  const result = await runRemoteServerUpdate(entry, transport, () => {})
  const refusal = update.refusal()
  if (refusal) {
    throw refusal
  }
  if (result.phase !== 'updated' && result.phase !== 'current') {
    throw new RuntimeClientError(
      'remote_server_update_failed',
      result.error ?? 'The server update did not complete.',
      result
    )
  }
  printResult(
    {
      ...local,
      result: { ...result, outcome: result.phase === 'updated' ? 'updated' : 'already-current' }
    },
    json,
    () => `${environment.name} now runs ${result.currentVersion}.`
  )
  return true
}
