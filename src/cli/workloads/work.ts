import type { CommandHandler } from '../dispatch/dispatch'
import type { HeavyCommandQueueStatus } from '../../shared/host-workloads/heavy-command-types'
import { printResult } from '../output/command-result-output'
import { runHeavyCommandCli } from './heavy-command-runner'

export const WORK_HANDLERS: Record<string, CommandHandler> = {
  'work status': async ({ client, json }) => {
    const result = await client.call<HeavyCommandQueueStatus>('heavyCommands.status')
    printResult(result, json, (status) =>
      [
        `${status.occupiedSlots}/${status.policy.maxConcurrent} heavy command slots, ${status.queuedCount} queued${status.queuedCount > 0 && status.waitReason ? `; waiting for ${status.waitReason}` : ''}`,
        ...status.jobs.map(
          (job) => `${job.id} ${job.state}${job.position ? ` #${job.position}` : ''} ${job.label}`
        )
      ].join('\n')
    )
  },
  'work run': async ({ rawArgs, cwd }) => runHeavyCommandCli((rawArgs ?? []).slice(2), cwd, true),
  'work wrap': async ({ rawArgs, cwd }) => runHeavyCommandCli((rawArgs ?? []).slice(2), cwd, false)
}
