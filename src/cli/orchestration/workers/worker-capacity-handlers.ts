import type { CommandHandler } from '../../dispatch/dispatch'
import { printResult } from '../../output/command-result-output'
import { getOptionalStringFlag, getRequiredStringFlag } from '../../arguments/flags'
import { RuntimeClientError } from '../../runtime/connection/types'

type CapacityReceipt = {
  maxLive: number | null
  perRepo: Record<string, number>
  live: number
  repo: { id: string; live: number; max: number | null } | null
}

function limitText(max: number | null): string {
  return max === null ? 'no limit' : `limit ${max}`
}

function formatCapacity(receipt: CapacityReceipt): string {
  const lines = [`Live workers on this host: ${receipt.live} (${limitText(receipt.maxLive)})`]
  if (receipt.repo) {
    lines.push(
      `Project ${receipt.repo.id}: ${receipt.repo.live} live (${limitText(receipt.repo.max)})`
    )
  }
  for (const [repoId, max] of Object.entries(receipt.perRepo)) {
    if (repoId !== receipt.repo?.id) {
      lines.push(`Project ${repoId}: limit ${max}`)
    }
  }
  return lines.join('\n')
}

/** `none` removes the limit; 0 refuses every start until it is raised. */
function parseMax(text: string): number | null {
  if (text === 'none') {
    return null
  }
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text))) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--max takes a whole number of workers, or none to remove the limit; got ${text}.`
    )
  }
  return Number(text)
}

export const ORCHESTRATION_WORKER_CAPACITY_HANDLERS: Record<string, CommandHandler> = {
  'orchestration capacity-show': async ({ flags, client, json }) => {
    const repo = getOptionalStringFlag(flags, 'repo')
    const result = await client.call<CapacityReceipt>(
      'orchestration.capacityShow',
      repo ? { repo } : {}
    )
    printResult(result, json, formatCapacity)
  },
  'orchestration capacity-set': async ({ flags, client, json }) => {
    const repo = getOptionalStringFlag(flags, 'repo')
    const result = await client.call<CapacityReceipt>('orchestration.capacitySet', {
      max: parseMax(getRequiredStringFlag(flags, 'max')),
      ...(repo ? { repo } : {})
    })
    printResult(result, json, formatCapacity)
  }
}
