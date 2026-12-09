import type { CommandHandler } from '../../dispatch/dispatch'
import { printResult } from '../../output/command-result-output'
import {
  getOptionalNullableNumberFlag,
  getOptionalStringFlag,
  getRepeatedStringFlag,
  getRequiredStringFlag
} from '../../arguments/flags'
import { RuntimeClientError } from '../../runtime/connection/types'
import { formatMib } from '../../../shared/orchestration/hosts/host-resources-contract'
import { getOptionalSizeMibFlag } from './size-flags'
import {
  effectiveMaxWorkers,
  type HostListResult,
  type HostRemoveResult,
  type RegisteredHost
} from '../../../shared/orchestration/hosts/host-registry-contract'

function maxWorkersText(host: RegisteredHost): string {
  const cap = effectiveMaxWorkers(host)
  if (cap === null) {
    return ''
  }
  return host.maxWorkers === null ? ` max-workers=auto ${cap}` : ` max-workers=${cap}`
}

function formatHost(host: RegisteredHost): string {
  const labels = Object.entries(host.labels).map(([k, v]) => `${k}=${v}`)
  const facts = host.facts
  return [
    `${host.name} (${host.environmentId})`,
    `  class=${host.hostClass} accepts=${host.accepts.join(',')} trust=${host.trust}${maxWorkersText(host)}`,
    `  lease=${host.leaseState ?? 'none'} workers=${host.load}${labels.length ? ` labels=${labels.join(',')}` : ''}`,
    facts
      ? `  os=${facts.os ?? '?'} orca=${facts.appVersion ?? '?'} agents=${facts.agents?.join(',') ?? '?'} seen=${facts.observedAt}`
      : '  no facts yet (run with --refresh)',
    ...(host.probeError ? [`  did not answer: ${host.probeError}`] : []),
    ...(host.draining ? ['  draining: no new work goes there until it is undrained'] : []),
    ...roleLines(host),
    ...roomLines(host),
    ...(host.identityChangedAt
      ? [`  reports another installation since ${host.identityChangedAt}; trust reset to none`]
      : [])
  ].join('\n')
}

function roleLines(host: RegisteredHost): string[] {
  if (host.fleetRole === undefined) {
    return []
  }
  const role =
    host.fleetRole === 'worker'
      ? `fleet worker (${host.workerVia ?? 'owner'})`
      : host.fleetRole === 'stopping'
        ? 'leaving the fleet (no new work; remote host once its workers are gone)'
        : 'remote host only (a person makes it a fleet worker with Use as fleet worker in Fleet)'
  const cu = host.facts?.computerUse
  const computer =
    cu === undefined || cu === null
      ? []
      : [`  computer use: ${cu.state}${cu.reason ? ` (${cu.reason})` : ''}`]
  return [`  role: ${role}`, ...computer]
}

function roomLines(host: RegisteredHost): string[] {
  const r = host.facts?.resources
  const room = host.room
  if (!room) {
    return []
  }
  if (!r) {
    return host.facts ? ['  resources: not reported (older Orca)'] : []
  }
  const disk = r.diskFreeMib === null ? '?' : formatMib(r.diskFreeMib)
  const load = r.load1 === null ? '' : ` load=${r.load1}/${r.cpuCount}`
  return [
    `  ram=${formatMib(r.ramAvailableMib)} free of ${formatMib(r.ramTotalMib)} cpus=${r.cpuCount}${load} disk=${disk} free${r.pnpmStore ? ' pnpm-store' : ''}`,
    `  room: ${room.ramLeftMib === null ? '?' : formatMib(Math.max(0, room.ramLeftMib))} RAM to give, ${formatMib(room.committedRamMib)} held by this Orca's work, reserve=${room.ramReserveMib === null ? '?' : formatMib(room.ramReserveMib)}${room.policy.ramReserveMib === null ? ' (auto)' : ''} disk-floor=${formatMib(room.diskFloorMib)}`,
    ...(room.policy.workerRamMib !== null || room.policy.workerCpu !== null
      ? [
          `  worker budget: ${room.policy.workerRamMib === null ? '' : `${formatMib(room.committedRamMib)} of ${formatMib(room.policy.workerRamMib)} RAM`}${room.policy.workerRamMib !== null && room.policy.workerCpu !== null ? ', ' : ''}${room.policy.workerCpu === null ? '' : `${room.committedCpu} of ${room.policy.workerCpu} CPUs`} used by workers`
        ]
      : []),
    ...(room.unconfirmedStarts > 0
      ? [
          `  ${room.unconfirmedStarts} start(s) sent there have not answered yet; they count as running until they do`
        ]
      : [])
  ]
}

function parseLabels(entries: string[]): Record<string, string> {
  return Object.fromEntries(
    entries.map((entry) => {
      const eq = entry.indexOf('=')
      if (eq <= 0) {
        throw new RuntimeClientError('invalid_argument', `--label needs key=value, got "${entry}".`)
      }
      return [entry.slice(0, eq), entry.slice(eq + 1)]
    })
  )
}

function listFlag(flags: Map<string, string | boolean>, name: string): string[] | undefined {
  const value = getOptionalStringFlag(flags, name)
  return value === undefined ? undefined : value.split(',').map((part) => part.trim())
}

export const ORCHESTRATION_HOST_HANDLERS: Record<string, CommandHandler> = {
  'orchestration host-list': async ({ flags, client, json }) => {
    const result = await client.call<HostListResult>('orchestration.hostList', {
      refresh: flags.has('refresh') || undefined
    })
    printResult(result, json, (r) => r.hosts.map(formatHost).join('\n'))
  },
  'orchestration host-set': async ({ flags, client, json }) => {
    const labels = getRepeatedStringFlag(flags, 'label')
    const result = await client.call('orchestration.hostSet', {
      host: getRequiredStringFlag(flags, 'host'),
      hostClass: getOptionalStringFlag(flags, 'class'),
      accepts: listFlag(flags, 'accepts'),
      trust: getOptionalStringFlag(flags, 'trust'),
      labels: labels.length ? parseLabels(labels) : undefined,
      unlabel: listFlag(flags, 'unlabel'),
      maxWorkers: getOptionalNullableNumberFlag(flags, 'max-workers'),
      ramReserveMib: getOptionalSizeMibFlag(flags, 'ram-reserve', { nullable: true }),
      diskFloorMib: getOptionalSizeMibFlag(flags, 'disk-floor', { nullable: true }),
      workerRamMib: getOptionalSizeMibFlag(flags, 'worker-ram', { nullable: true }),
      workerCpu: getOptionalNullableNumberFlag(flags, 'worker-cpu')
    })
    printResult(result, json, () => 'Host settings saved.')
  },
  'orchestration host-remove': async ({ flags, client, json }) => {
    const result = await client.call<HostRemoveResult>('orchestration.hostRemove', {
      host: getRequiredStringFlag(flags, 'host'),
      force: flags.get('force') === true || undefined
    })
    printResult(result, json, (r) =>
      [
        `Removed ${r.name}. Its history stays in Fleet history.`,
        ...(r.fencedWorkers > 0
          ? [`${r.fencedWorkers} worker${r.fencedWorkers === 1 ? '' : 's'} on it stopped.`]
          : [])
      ].join('\n')
    )
  },
  'orchestration project-limit': async ({ flags, client, json }) => {
    const max = getOptionalNullableNumberFlag(flags, 'max-workers')
    if (max === undefined) {
      throw new RuntimeClientError('invalid_argument', '--max-workers needs a number or null.')
    }
    const result = await client.call('orchestration.projectLimitSet', {
      repo: getRequiredStringFlag(flags, 'repo'),
      maxWorkers: max
    })
    printResult(result, json, () =>
      max === null ? 'Project limit removed.' : `Project limit saved: ${max} worker(s) at once.`
    )
  },
  'orchestration project-limits': async ({ client, json }) => {
    const result = await client.call<{
      projects: { projectKey: string; maxWorkers: number; running: number }[]
    }>('orchestration.projectLimitList', {})
    printResult(result, json, (r) =>
      r.projects.length
        ? r.projects
            .map((p) => `${p.projectKey}: ${p.running} of ${p.maxWorkers} workers`)
            .join('\n')
        : 'No project limits.'
    )
  },
  'orchestration host-repo-link': async ({ flags, client, json }) => {
    const result = await client.call<{ links: HostRepoLinkRow[] }>('orchestration.hostRepoLink', {
      host: getRequiredStringFlag(flags, 'host'),
      hostRepo: getRequiredStringFlag(flags, 'host-repo'),
      repo: getOptionalStringFlag(flags, 'repo'),
      remove: flags.has('remove') || undefined
    })
    printResult(result, json, formatLinks)
  },
  'orchestration host-repo-links': async ({ flags, client, json }) => {
    const result = await client.call<{ links: HostRepoLinkRow[] }>('orchestration.hostRepoLinks', {
      host: getOptionalStringFlag(flags, 'host')
    })
    printResult(result, json, formatLinks)
  }
}

type HostRepoLinkRow = { environmentId: string; hostRepo: string; checkoutPath: string }

function formatLinks(result: { links: HostRepoLinkRow[] }): string {
  return result.links.length
    ? result.links.map((l) => `${l.environmentId} ${l.hostRepo} -> ${l.checkoutPath}`).join('\n')
    : 'No repo links.'
}
