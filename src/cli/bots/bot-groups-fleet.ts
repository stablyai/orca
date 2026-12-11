import { listEnvironments } from '../../shared/remote-runtime/host-store/runtime-environment-store'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { RuntimeClient } from '../runtime/client'
import {
  RuntimeClientError,
  RuntimeRpcFailureError,
  type RuntimeCallOptions
} from '../runtime/connection/types'
import type { BotGroupHostTarget, BotGroupsRpcClient } from './bot-groups'
import type {
  BotGroupHostSummary,
  BotGroupListResult,
  BotGroupSummary,
  BotGroupUnreachableHost
} from './bot-groups-format'

/** Aligned with ROSTER_READ_TIMEOUT_MS so slow paired servers cannot stall local group discovery. */
export const BOT_GROUPS_PAIRED_READ_TIMEOUT_MS = 4_000

export type PairedBotGroupEnvironment = {
  id: string
  name: string
}

export type ReadHostBotGroupsFn = (
  client: BotGroupsRpcClient,
  target?: BotGroupHostTarget,
  options?: RuntimeCallOptions
) => Promise<RuntimeRpcSuccess<BotGroupListResult>>

export type BotGroupsFleetDependencies = {
  listPairedEnvironments: (userDataPath: string) => Promise<readonly PairedBotGroupEnvironment[]>
  createClient: (
    userDataPath: string,
    timeoutMs: number,
    environmentId: string
  ) => BotGroupsRpcClient
  timeoutMs?: number
}

const defaultFleetDependencies: BotGroupsFleetDependencies = {
  listPairedEnvironments: async (userDataPath) =>
    (await listEnvironments(userDataPath)).map(({ id, name }) => ({ id, name })),
  createClient: (userDataPath, timeoutMs, environmentId) =>
    new RuntimeClient(userDataPath, timeoutMs, null, environmentId)
}

type PairedServerReadResult = {
  host: BotGroupHostSummary
  groups: BotGroupSummary[]
  unreachable: BotGroupUnreachableHost | null
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isUnsupportedBotGroupsError(error: unknown): boolean {
  return (
    (error instanceof RuntimeClientError && error.code === 'incompatible_runtime') ||
    (error instanceof RuntimeRpcFailureError && error.code === 'method_not_found')
  )
}

async function readPairedServerBotGroups(
  userDataPath: string,
  environment: PairedBotGroupEnvironment,
  readHost: ReadHostBotGroupsFn,
  dependencies: BotGroupsFleetDependencies,
  parentSignal: AbortSignal
): Promise<PairedServerReadResult> {
  const timeoutMs = dependencies.timeoutMs ?? BOT_GROUPS_PAIRED_READ_TIMEOUT_MS
  const timeoutMessage = `Timed out after ${timeoutMs}ms`
  const controller = new AbortController()
  let timedOut = false
  const onParentAbort = () => controller.abort()
  if (parentSignal.aborted) {
    controller.abort()
  } else {
    parentSignal.addEventListener('abort', onParentAbort, { once: true })
  }
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  try {
    const serverClient = dependencies.createClient(userDataPath, timeoutMs, environment.id)
    const reply = await readHost(
      serverClient,
      { kind: 'environment', environment: environment.name, environmentId: environment.id },
      { timeoutMs, signal: controller.signal }
    )
    if (timedOut) {
      throw new RuntimeClientError('runtime_timeout', timeoutMessage)
    }
    const [host] = reply.result.hosts
    if (!host) {
      throw new RuntimeClientError(
        'invalid_runtime_response',
        `Missing host summary for ${environment.name}.`
      )
    }
    return { host, groups: reply.result.groups, unreachable: null }
  } catch (error) {
    const status = !timedOut && isUnsupportedBotGroupsError(error) ? 'unsupported' : 'unreachable'
    const reason = timedOut ? timeoutMessage : errorMessage(error)
    const entry: BotGroupUnreachableHost = {
      kind: 'environment',
      environment: environment.name,
      environmentId: environment.id,
      status,
      error: reason
    }
    return { host: entry, groups: [], unreachable: entry }
  } finally {
    clearTimeout(timer)
    parentSignal.removeEventListener('abort', onParentAbort)
  }
}

export async function readBotGroupsAcrossServers(
  localClient: BotGroupsRpcClient,
  readHost: ReadHostBotGroupsFn,
  dependencies: BotGroupsFleetDependencies = defaultFleetDependencies
): Promise<RuntimeRpcSuccess<BotGroupListResult>> {
  const pairedAbort = new AbortController()
  const localPromise = readHost(localClient, { kind: 'local' })
  const pairedPromise = dependencies
    .listPairedEnvironments(localClient.userDataPath)
    .then((environments) =>
      Promise.all(
        environments.map((environment) =>
          readPairedServerBotGroups(
            localClient.userDataPath,
            environment,
            readHost,
            dependencies,
            pairedAbort.signal
          )
        )
      )
    )
  // Observe early rejection while the original promise remains available to report it.
  void pairedPromise.catch(() => {})

  let local: RuntimeRpcSuccess<BotGroupListResult>
  try {
    local = await localPromise
  } catch (error) {
    pairedAbort.abort()
    // Drain paired promises so no unhandled rejection leaks after local fails.
    await pairedPromise.catch(() => [])
    throw error
  }

  const paired = await pairedPromise
  return {
    ...local,
    result: {
      hosts: [...local.result.hosts, ...paired.map((entry) => entry.host)],
      groups: [...local.result.groups, ...paired.flatMap((entry) => entry.groups)],
      unreachable: paired.flatMap((entry) => (entry.unreachable ? [entry.unreachable] : []))
    }
  }
}
