import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type { CommandHandler } from '../dispatch/dispatch'
import { formatEnvironment, formatEnvironmentList } from './environment-format'
import { formatHostList, formatHostName, type HostNameResult } from './host-format'
import { printResult } from '../output/command-result-output'
import { parseHostFlag } from './execution-host-flag'
import {
  fetchSshTargetSummaries,
  formatSavedEnvironmentSelector,
  LOCAL_HOST_LIST_NAME
} from './host-selector-alternatives'
import { normalizeTypedName } from '#shared/text/typed-name-normalization'
import { getDefaultUserDataPath } from '../runtime/profile/metadata'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import { countServerUnsavedFiles, formatRemovedEnvironment } from './server-unsaved-file-count'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type {
  OrcadManagedForgetResult,
  OrcadManagedStopResult
} from '#shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import { report } from './managed-server'

import { rejectRemoteSelectionFlags } from '../dispatch/remote-selection-flag-rejection'
import { redactRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  addEnvironmentFromPairingCode,
  addOrUpdateEnvironmentFromPairingCode,
  removeEnvironment,
  resolveEnvironment,
  type EnvironmentAddResult,
  type EnvironmentRemoveResult
} from '../runtime/pairing/environments'
import { refuseReservedEnvironmentName } from './local-environment-selector'
import { listEnvironments } from '#shared/remote-runtime/host-store/runtime-environment-store'

export const ENVIRONMENT_HANDLERS: Record<string, CommandHandler> = {
  'host name': async ({ client, flags, json }) => {
    const requestedName = flags.get('name')
    if (requestedName !== undefined && typeof requestedName !== 'string') {
      throw new RuntimeClientError('invalid_argument', 'Missing value for --name')
    }
    if (typeof requestedName === 'string') {
      // Check name support before an older settings schema can reject the write as invalid_params.
      const current = await client.call('status.get')
      if (current.result.machineName === undefined) {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'This Orca runtime does not support machine names. Update Orca on that host and try again.'
        )
      }
      await client.call('settings.update', { machineName: requestedName })
    }
    // A blank override restores the detected name; read it from the runtime after writing.
    const status = await client.call('status.get')
    printResult({ ...status, result: describeRuntimeHost(status.result) }, json, formatHostName)
  },
  'environment add': async ({ flags, json }) => {
    const usage = json
      ? undefined
      : 'Choose a local name with --name <name> and supply the server pairing code with --pairing-code <code>.'
    const name = getRequiredStringFlag(flags, 'name', usage)
    refuseReservedEnvironmentName(name)
    const pairingCode = getRequiredStringFlag(flags, 'pairing-code', usage)
    const [{ probeCliPairingCode }, { exchangeSavedEnvironmentPairing }] = await Promise.all([
      import('../runtime/pairing/environment-pairing-exchange.js'),
      import('../../shared/remote-runtime/host-store/runtime-environment-pairing-exchange.js')
    ])
    const probe = await probeCliPairingCode(pairingCode)
    const userDataPath = getDefaultUserDataPath()
    // Only a host that just accepted this code may replace a saved pairing (#52599).
    const { environment: saved, updatedExisting } = probe
      ? await addOrUpdateEnvironmentFromPairingCode(userDataPath, {
          name,
          pairingCode,
          runtimeId: probe.runtimeId,
          hostPlatform: probe.hostPlatform
        })
      : {
          environment: await addEnvironmentFromPairingCode(userDataPath, { name, pairingCode }),
          updatedExisting: false
        }
    // Exchange only once saved: a refused save (taken name) must leave the single-use link unused.
    const environment = redactRuntimeEnvironment(
      probe
        ? await exchangeSavedEnvironmentPairing({
            userDataPath,
            saved,
            offer: probe.offer,
            hostCapabilities: probe.capabilities
          })
        : saved
    )
    printResult(
      localSuccess({ environment, ...(updatedExisting ? { updatedExisting: true as const } : {}) }),
      json,
      (result: EnvironmentAddResult) =>
        result.updatedExisting
          ? `This server is already paired as "${result.environment.name}"; updated its connection.`
          : `Saved environment ${result.environment.name} (${result.environment.id}).`
    )
  },
  'host list': async ({ client, flags, json }) => {
    rejectLocalPairingStoreRetargeting(
      flags,
      '`orca host list`. It answers from this machine\u2019s own pairing store, so a routed answer would name servers paired with a different machine.',
      'Run `orca host list` on that machine to see the SSH targets registered there.'
    )
    const { targets } = await fetchSshTargetSummaries(client).catch((error: unknown) => {
      // An older running Orca must say so instead of seeming to have no SSH hosts.
      if (isMethodMissing(error, HOSTS_BEFORE.v1_4_153)) {
        throw error
      }
      return { targets: [] }
    })
    const sshTargets = targets.map((target) => ({
      kind: 'ssh' as const,
      name: target.label,
      id: target.id,
      selector: `--host ssh:${target.id}`,
      ...(target.connected === undefined ? {} : { connected: target.connected }),
      ...(target.connectionStatus ? { connectionStatus: target.connectionStatus } : {}),
      ...(target.remotePlatform ? { platform: target.remotePlatform } : {})
    }))
    // Read the local pairing store without dialing every server, so listing works offline.
    const localStatus = await readLocalHostDescriptor(client)
    const paired = await listEnvironments(getDefaultUserDataPath())
    const relayed =
      flags.get('include-wsl') === true
        ? await listRelayedWslHostsForCli(paired)
        : { hosts: [], unknown: [], platforms: new Map<string, NodeJS.Platform>() }
    const environments = paired.map((environment) => ({
      kind: 'environment' as const,
      name: environment.name,
      id: environment.id,
      platform: relayed.platforms.get(environment.id) ?? environment.hostPlatform,
      selector: formatSavedEnvironmentSelector(environment)
    }))
    const hosts = [
      {
        kind: 'local' as const,
        name: LOCAL_HOST_LIST_NAME,
        id: 'local',
        selector: '--host local',
        ...localStatus,
        platform: localStatus.platform ?? process.platform
      },
      ...sshTargets,
      ...environments,
      ...relayed.hosts
    ]
    const relayedWslUnknown =
      relayed.unknown.length > 0 ? { relayedWslUnknown: relayed.unknown } : {}
    printResult(localSuccess({ hosts, ...relayedWslUnknown }), json, formatHostList)
  },
  // Managed-server lifecycle: Settings' Stop…/Forget… without the desktop UI.
  'host stop': async ({ client, flags, json }) => {
    const selector = requireManagementSelector(flags, '`orca host stop`')
    if (flags.get('yes') !== true) {
      throw new RuntimeClientError(
        'confirmation_required',
        `Stopping ${selector} ends its terminals and unlinks it from this machine. Re-run with --yes to confirm.`
      )
    }
    const response = await client.call<OrcadManagedStopResult>('managedServer.stop', { selector })
    report(response, json, ['unlinked'], () => `Stopped the Orca server on ${selector}.`)
  },
  'host forget': async ({ client, flags, json }) => {
    const selector = requireManagementSelector(flags, '`orca host forget`')
    if (flags.get('yes') !== true) {
      throw new RuntimeClientError(
        'confirmation_required',
        `Forgetting ${selector} unlinks it from this machine without contacting its host. Re-run with --yes to confirm.`
      )
    }
    // Headless serve publishes no managed-server actions, so forget has its own local method.
    let response: RuntimeRpcSuccess<OrcadManagedForgetResult>
    try {
      response = await client.call<OrcadManagedForgetResult>('managedServer.forgetLocal', {
        selector
      })
    } catch (error) {
      if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'This Orca runtime predates `orca host forget`. Update Orca on that host and try again.'
        )
      }
      throw error
    }
    report(
      response,
      json,
      ['forgotten'],
      () => `Forgot the Orca server registration ${selector} (host not contacted).`,
      (result) =>
        'code' in result && result.code === 'managed_server_unavailable'
          ? `On a desktop runtime, run \`orca environment forget --environment ${selector} --yes\` instead.`
          : null
    )
  },

  'host rm': async ({ client, flags, json }) => {
    rejectLocalPairingStoreRetargeting(
      flags,
      '`orca host rm`. It removes an SSH target from this machine\u2019s own Orca runtime, the same one `orca host list` reads.',
      'Run `orca host rm` on that machine to remove an SSH target registered there.'
    )
    const targetId = requireSshHostFlag(flags)
    // Unlike listSshTargets, this keeps runtime_unavailable instead of reporting an unknown target.
    const { targets } = await fetchSshTargetSummaries(client)
    const target = targets.find((candidate) => candidate.id === targetId)
    if (!target) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Unknown SSH target in --host ssh:${targetId}: this Orca host has no SSH target with that id.`,
        {
          knownSshTargets: targets,
          nextSteps: ['Run `orca host list` to see each SSH target and its --host ssh:<id> flag.']
        }
      )
    }
    // Same RPC as the UI: the runtime tombstones the alias so the ~/.ssh/config import skips it.
    const response = await client.call('ssh.removeTarget', { targetId })
    const removed = { kind: 'ssh' as const, name: target.label, id: target.id }
    printResult(
      { ...response, result: { removed } },
      json,
      (result: { removed: typeof removed }) =>
        `Removed SSH target ${result.removed.name} (${result.removed.id}).`
    )
  },
  'environment list': async ({ flags, json }) => {
    rejectLocalPairingStoreRetargeting(
      flags,
      '`orca environment list`. Paired servers are stored on this machine, so there is no other host to ask.',
      'Run `orca environment list` on that machine to see the servers paired with it.'
    )
    const environments = (await listEnvironments(getDefaultUserDataPath())).map(
      redactRuntimeEnvironment
    )
    printResult(localSuccess({ environments }), json, formatEnvironmentList)
  },
  'environment show': async ({ flags, json }) => {
    const selector = getRequiredStringFlag(flags, 'environment')
    const environment = redactRuntimeEnvironment(
      await resolveEnvironment(getDefaultUserDataPath(), selector)
    )
    printResult(localSuccess({ environment }), json, ({ environment: value }) =>
      formatEnvironment(value)
    )
  },
  'environment rm': async ({ client, flags, json }) => {
    const userDataPath = getDefaultUserDataPath()
    const { id } = await resolveEnvironment(
      userDataPath,
      getRequiredStringFlag(flags, 'environment')
    )
    // Before the removal, after which the running Orca deletes them.
    const unsaved = await countServerUnsavedFiles(client, id)
    const removed = redactRuntimeEnvironment(await removeEnvironment(userDataPath, id))
    printResult(
      localSuccess({
        removed,
        ...(typeof unsaved === 'number' ? { discardedUnsavedFiles: unsaved } : {})
      }),
      json,
      (result: EnvironmentRemoveResult) => formatRemovedEnvironment(result, unsaved)
    )
  }
}

/** Each paired machine's own WSL hosts, dialed in parallel; reads only their catalogs. */
async function listRelayedWslHostsForCli(
  paired: readonly { id: string; name: string; source?: string; orcadDeployment?: unknown }[]
) {
  if (paired.length === 0) {
    return { hosts: [], unknown: [], platforms: new Map<string, NodeJS.Platform>() }
  }
  const [
    { listRelayedWslHostEntries, couldRelayWslHosts },
    { resolveRemoteConnection },
    transport
  ] = await Promise.all([
    import('./relayed-wsl-host-list.js'),
    import('../runtime/pairing/runtime-remote-pairing.js'),
    import('../runtime/connection/websocket-transport.js')
  ])
  const userDataPath = getDefaultUserDataPath()
  return await listRelayedWslHostEntries(paired.filter(couldRelayWslHosts), {
    resolveConnection: (environmentId) =>
      resolveRemoteConnection(userDataPath, null, environmentId),
    sendWithStatusPreflight: (connection, method, params, timeoutMs, validateStatus) =>
      transport.sendWebSocketRequestWithStatusPreflight(
        connection,
        method,
        params,
        timeoutMs,
        validateStatus
      )
  })
}

function describeRuntimeHost(
  status: Pick<RuntimeStatus, 'machineName' | 'hostPlatform'>
): HostNameResult {
  return {
    ...(status.machineName ? { machineName: status.machineName } : {}),
    ...(status.hostPlatform ? { platform: status.hostPlatform } : {})
  }
}

/** The local row of `host list` still prints when this machine's runtime is not running. */
async function readLocalHostDescriptor(client: RuntimeClient): Promise<HostNameResult> {
  try {
    return describeRuntimeHost((await client.call('status.get')).result)
  } catch {
    return {}
  }
}

// Both listings read the local pairing store; reject flags that imply a different runtime.
function rejectLocalPairingStoreRetargeting(
  flags: Map<string, string | boolean>,
  suffix: string,
  crossHostNextStep: string
): void {
  rejectRemoteSelectionFlags(flags, suffix, {
    nextSteps: [crossHostNextStep, 'Drop the flag to answer for this machine.']
  })
}

/** Managed-server lifecycle takes the server selector env-list prints, not `--host ssh:<id>`. */
function requireManagementSelector(flags: Map<string, string | boolean>, what: string): string {
  const selector = flags.get('environment')
  if (typeof selector === 'string' && selector.trim().length > 0) {
    return selector.trim()
  }
  throw new RuntimeClientError(
    'invalid_argument',
    `${what} needs --environment <server>: the selector \`orca environment list\` prints.`,
    { nextSteps: ['Run `orca environment list` and pass its id or name.'] }
  )
}

function requireSshHostFlag(flags: Map<string, string | boolean>): string {
  const host = parseHostFlag(flags)
  if (host?.kind === 'ssh') {
    return host.targetId
  }
  if (!host) {
    throw new RuntimeClientError('invalid_argument', 'Missing required --host ssh:<target-id>')
  }
  const named = host.kind === 'alias' ? host.alias : host.id
  const nextStep =
    host.kind === 'runtime'
      ? 'A paired Orca server is removed with `orca environment rm --environment <name>`.'
      : host.kind === 'local' || normalizeTypedName(named) === LOCAL_HOST_LIST_NAME
        ? 'This machine is always listed and cannot be removed.'
        : 'Pass the SSH target id as --host ssh:<target-id>; `orca host list` prints it.'
  throw new RuntimeClientError(
    'invalid_argument',
    `\`orca host rm\` removes saved SSH targets only, and --host ${named} is not one.`,
    { nextSteps: [nextStep, 'Run `orca host list` to see each SSH target and its --host flag.'] }
  )
}

function getRequiredStringFlag(
  flags: Map<string, string | boolean>,
  name: string,
  nextStep?: string
): string {
  const value = flags.get(name)
  if (typeof value !== 'string' || value.length === 0) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Missing required --${name}`,
      nextStep ? { nextSteps: [nextStep] } : undefined
    )
  }
  return value
}

function localSuccess<TResult>(result: TResult): RuntimeRpcSuccess<TResult> {
  return {
    id: 'local',
    ok: true,
    result,
    _meta: {
      runtimeId: 'local'
    }
  }
}
