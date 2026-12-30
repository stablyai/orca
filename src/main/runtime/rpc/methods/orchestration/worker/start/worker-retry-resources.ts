import { z } from 'zod'
import type { RuntimeOrchestrationPart } from '../../../../../orchestration/runtime-orchestration-part'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'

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
  runtime: {
    parts: {
      orchestration: Pick<
        RuntimeOrchestrationPart,
        'resolveOrchestrationWorkerServer' | 'callOrchestrationWorkerServer'
      >
    }
  },
  params: { retryOf?: string; on?: string; worktree?: string; skill?: string; account?: string },
  environmentId: string
): Promise<{ skill?: string; account?: string }> {
  if (params.skill !== undefined && params.account !== undefined) {
    return { skill: params.skill, account: params.account }
  }
  // Placement rejects cross-host retries without a workspace before reading the old host.
  if (
    params.on &&
    ((await runtime.parts.orchestration.resolveOrchestrationWorkerServer(params.on))
      .environmentId === environmentId ||
      params.worktree === undefined)
  ) {
    return {}
  }
  try {
    const server = await runtime.parts.orchestration.resolveOrchestrationWorkerServer(environmentId)
    const response = PriorResources.parse(
      await runtime.parts.orchestration.callOrchestrationWorkerServer(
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
