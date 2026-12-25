import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { peekRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { isIdleStopRefusal } from '@/runtime/rpc/compatibility/runtime-compatibility-probe'
import {
  GITHUB_PREVIEW_REFUSED,
  type GitHubPreviewRefused
} from '../../../../../shared/github/work-items/work-item-preview-refusal'
import { GITHUB_IDLE_PREVIEW_CAPABILITY } from '../../../../../shared/source-control/runtime/source-control-runtime-capabilities'

/** Rejects a prefetch that never reached GitHub, so an opened card knows to ask for itself. */
export const GITHUB_PREFETCH_NOT_STARTED = new Error('GitHub prefetch not started')

export function assertPrefetchWanted(prefetch: AbortSignal | undefined): void {
  if (prefetch?.aborted) {
    throw GITHUB_PREFETCH_NOT_STARTED
  }
}

/** An older host would queue a prefetch like an opened card. */
export function assertPrefetchHost(
  prefetch: AbortSignal | undefined,
  target: RuntimeClientTarget,
  runtime: { expectedEnvironmentRuntimeId?: string } | undefined
): void {
  assertPrefetchWanted(prefetch)
  if (!prefetch || target.kind !== 'environment') {
    return
  }
  const id = runtime?.expectedEnvironmentRuntimeId
  if (
    !id ||
    !peekRuntimeEnvironmentCapability(target.environmentId, GITHUB_IDLE_PREVIEW_CAPABILITY, id)
  ) {
    throw GITHUB_PREFETCH_NOT_STARTED
  }
}

const isRefused = (answer: unknown): answer is GitHubPreviewRefused =>
  answer === GITHUB_PREVIEW_REFUSED

export async function readPreviewAnswer<T>(
  prefetch: AbortSignal | undefined,
  request: Promise<T | GitHubPreviewRefused>
): Promise<T> {
  const answer = await request.catch((error: unknown) => {
    // A prefetch never wakes an idle-stopped host; the opened card may.
    throw prefetch && isIdleStopRefusal(error) ? GITHUB_PREFETCH_NOT_STARTED : error
  })
  if (isRefused(answer)) {
    throw GITHUB_PREFETCH_NOT_STARTED
  }
  return answer
}
