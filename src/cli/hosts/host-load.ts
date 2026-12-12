import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { resolveEnvironment } from '../runtime/pairing/environments'
import { HostLoadSummary } from '../../shared/diagnostics/host-load-summary'
import { listEnvironments } from '../../shared/remote-runtime/host-store/runtime-environment-store'
import { LOCAL_HOST_LIST_NAME } from './host-selector-alternatives'
import { isLocalEnvironmentSelector } from './local-environment-selector'

// host.load answers in about 200 ms; one slow server must not hold the whole --all listing.
const SWEEP_TIMEOUT_MS = 5_000

export type HostLoadHost = {
  kind: 'local' | 'environment'
  name: string
  id: string
  selector: string
}

export type HostLoadUnavailable = 'unreachable' | 'timeout' | 'unsupported'

export type HostLoadRow =
  | { host: HostLoadHost; load: HostLoadSummary }
  | { host: HostLoadHost; unavailable: HostLoadUnavailable; message: string }

type HostLoadTarget = {
  host: HostLoadHost
  client: Pick<RuntimeClient, 'call'>
}

const LOCAL_HOST: HostLoadHost = {
  kind: 'local',
  name: LOCAL_HOST_LIST_NAME,
  id: 'local',
  selector: '--host local'
}

const UNAVAILABLE_BY_CODE: ReadonlyMap<string, HostLoadUnavailable> = new Map([
  ['runtime_timeout', 'timeout'],
  ['incompatible_runtime', 'unsupported'],
  ['method_not_found', 'unsupported']
])

export async function readHostLoads(
  client: RuntimeClient,
  flags: ReadonlyMap<string, string | boolean>
): Promise<HostLoadRow[]> {
  const sweep = flags.get('all') === true
  const targets = sweep ? await sweepTargets(client, flags) : [await targetOf(client)]
  return await Promise.all(targets.map((target) => readHostLoad(target, sweep)))
}

async function targetOf(client: RuntimeClient): Promise<HostLoadTarget> {
  if (!client.isRemote) {
    return { host: LOCAL_HOST, client }
  }
  // A bare pairing code has no saved name to print.
  const environment = client.environmentSelector
    ? await resolveEnvironment(client.userDataPath, client.environmentSelector)
    : null
  return {
    host: environment
      ? environmentHost(environment)
      : {
          kind: 'environment',
          name: 'pairing-code',
          id: 'pairing-code',
          selector: '--pairing-code'
        },
    client
  }
}

async function sweepTargets(
  client: RuntimeClient,
  flags: ReadonlyMap<string, string | boolean>
): Promise<HostLoadTarget[]> {
  const environment = flags.get('environment')
  if (environment !== undefined && !isLocalEnvironmentSelector(environment)) {
    throw new RuntimeClientError('invalid_argument', 'Use either --environment or --all.')
  }
  if (flags.has('pairing-code')) {
    throw new RuntimeClientError('invalid_argument', 'Use either --pairing-code or --all.')
  }
  // Explicit nulls keep an ambient ORCA_ENVIRONMENT from standing in for this machine.
  const local = new RuntimeClient(client.userDataPath, SWEEP_TIMEOUT_MS, null, null)
  const servers = (await listEnvironments(client.userDataPath)).map((server): HostLoadTarget => ({
    host: environmentHost(server),
    client: new RuntimeClient(client.userDataPath, SWEEP_TIMEOUT_MS, null, server.id)
  }))
  return [{ host: LOCAL_HOST, client: local }, ...servers]
}

function environmentHost(environment: { id: string; name: string }): HostLoadHost {
  return {
    kind: 'environment',
    name: environment.name,
    id: environment.id,
    selector: `--environment ${environment.name}`
  }
}

async function readHostLoad(
  { host, client }: HostLoadTarget,
  sweep: boolean
): Promise<HostLoadRow> {
  let reply: unknown
  try {
    reply = (await client.call<unknown>('host.load')).result
  } catch (error) {
    const code = error instanceof RuntimeClientError ? error.code : ''
    // A bad flag value is the caller's to fix; a sweep has none, so there it is that server's state.
    if (code === 'invalid_argument' && !sweep) {
      throw error
    }
    return {
      host,
      unavailable: UNAVAILABLE_BY_CODE.get(code) ?? 'unreachable',
      message:
        code === 'method_not_found'
          ? 'This Orca does not report load (no host.load.v1). Update Orca on that host.'
          : error instanceof Error
            ? error.message
            : String(error)
    }
  }
  const load = HostLoadSummary.safeParse(reply)
  return load.success
    ? { host, load: load.data }
    : {
        host,
        unavailable: 'unsupported',
        message: 'This Orca answered host.load in a shape this CLI does not read.'
      }
}
