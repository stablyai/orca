import type { CommandHandler } from '../../dispatch/dispatch'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { printResult } from '../../output/command-result-output'
import {
  getOptionalNonNegativeIntegerFlag,
  getOptionalNullableNumberFlag,
  getOptionalStringFlag,
  getRepeatedStringFlag,
  getRequiredStringFlag
} from '../../arguments/flags'
import { RuntimeClientError } from '../../runtime/connection/types'
import type {
  HostPoolListResult,
  HostPoolStatus
} from '#shared/orchestration/hosts/host-pool-contract'
import { parsePoolBudget, parsePoolSizes, poolLimitLines } from './pool-limit-flags'

function formatPools(result: HostPoolListResult): string {
  if (result.pools.length === 0) {
    return 'No pools are declared.'
  }
  return result.pools
    .flatMap((status) => [...poolHead(status), ...poolLimitLines(status), ...poolMembers(status)])
    .join('\n')
}

function poolHead({ pool, members, waiting }: HostPoolStatus): string[] {
  return [
    `${pool.name}: ${members.length}/${pool.maxMembers} members, ${pool.memberMaxWorkers === null ? 'no worker limit per member' : `${pool.memberMaxWorkers} worker(s) each`}, idle suspend ${pool.idleSuspendSeconds}s, recipe ${pool.recipeId} in ${pool.repoPath}${waiting.length ? `, ${waiting.length} start(s) waiting since ${waiting[0]}` : ''}`
  ]
}

function poolMembers({ members }: HostPoolStatus): string[] {
  return members.map(
    (m) =>
      `  ${m.instanceId} ${m.state}${m.sizeClass ? ` ${m.sizeClass}` : ''}${m.environmentId ? ` (${m.environmentId})` : ''}${m.idleSince ? ` idle since ${m.idleSince}` : ''}${m.lastError ? ` - ${m.lastError}` : ''}`
  )
}

function parseLabels(entries: string[]): Record<string, string> | undefined {
  if (entries.length === 0) {
    return undefined
  }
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

export const ORCHESTRATION_POOL_HANDLERS: Record<string, CommandHandler> = {
  'orchestration pool-set': async ({ flags, client, json }) => {
    const accepts = getOptionalStringFlag(flags, 'accepts')
    const idleMinutes = getOptionalNonNegativeIntegerFlag(flags, 'idle-suspend-min')
    const result = await client.call<RpcResultByMethod['orchestration.poolSet']>(
      'orchestration.poolSet',
      {
        pool: getRequiredStringFlag(flags, 'pool'),
        repoPath: getOptionalStringFlag(flags, 'repo'),
        recipeId: getOptionalStringFlag(flags, 'recipe'),
        maxMembers: getOptionalNonNegativeIntegerFlag(flags, 'max-members'),
        memberMaxWorkers: getOptionalNullableNumberFlag(flags, 'member-workers'),
        idleSuspendSeconds: idleMinutes === undefined ? undefined : idleMinutes * 60,
        accepts: accepts?.split(',').map((weight) => weight.trim()),
        trust: getOptionalStringFlag(flags, 'trust'),
        labels: parseLabels(getRepeatedStringFlag(flags, 'label')),
        sizes: parsePoolSizes(getRepeatedStringFlag(flags, 'size')),
        budget: parsePoolBudget(getOptionalStringFlag(flags, 'budget'))
      }
    )
    printResult(result, json, (pool) => `Pool ${pool.name} saved.`)
  },
  'orchestration pool-list': async ({ flags, client, json }) => {
    const result = await client.call('orchestration.poolList', {
      pool: getOptionalStringFlag(flags, 'pool')
    })
    printResult(result, json, formatPools)
  },
  'orchestration pool-remove': async ({ flags, client, json }) => {
    const result = await client.call('orchestration.poolRemove', {
      pool: getRequiredStringFlag(flags, 'pool'),
      destroyMembers: flags.has('destroy-members') || undefined
    })
    printResult(
      result,
      json,
      (r) =>
        `Pool ${r.removed} removed${r.destroyed ? `, ${r.destroyed} member(s) destroyed` : ''}.`
    )
  }
}
