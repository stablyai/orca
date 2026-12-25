import { z } from 'zod'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { lazyZodSchema } from '../../../../../../../shared/schema/lazy-zod-schema'

const PriorResources = lazyZodSchema(() =>
  z.object({
    worker: z.object({
      startOptions: z.object({
        skill: z.string().nullish(),
        account: z.string().nullish()
      })
    })
  })
)

export async function remoteRetryResources(
  runtime: Partial<
    Pick<OrcaRuntimeService, 'resolveOrchestrationWorkerServer' | 'callOrchestrationWorkerServer'>
  >,
  params: { retryOf?: string; on?: string; worktree?: string; skill?: string; account?: string },
  environmentId: string
): Promise<{ skill?: string; account?: string }> {
  if (params.skill !== undefined && params.account !== undefined) {
    return { skill: params.skill, account: params.account }
  }
  // Placement rejects cross-host retries without a workspace before reading the old host.
  if (
    params.on &&
    ((await runtime.resolveOrchestrationWorkerServer?.(params.on))?.environmentId ===
      environmentId ||
      params.worktree === undefined)
  ) {
    return {}
  }
  try {
    const server = await runtime.resolveOrchestrationWorkerServer?.(environmentId)
    if (!server || !runtime.callOrchestrationWorkerServer) {
      throw new Error('Worker server is unavailable')
    }
    const response = PriorResources.parse(
      await runtime.callOrchestrationWorkerServer(
        environmentId,
        'orchestration.workerShow',
        { dispatch: params.retryOf },
        10_000,
        undefined,
        { expectedEnvironmentPairingRevision: server.pairingRevision }
      )
    )
    return {
      skill: params.skill ?? response.worker.startOptions.skill ?? undefined,
      account: params.account ?? response.worker.startOptions.account ?? undefined
    }
  } catch {
    throw new OrchestrationError(
      'capability_unsupported',
      'Cannot recover skill/account selections from the original worker host. Retry on that host, restore its connection, or explicitly specify both --skill and --account. No effects were applied.',
      { effectsApplied: false }
    )
  }
}
