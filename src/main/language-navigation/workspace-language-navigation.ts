import type {
  LanguageNavigationResult,
  LanguageNavigationServerQuery
} from '../../shared/language-navigation/language-navigation-contract'
import { isFloatingWorkspaceSelector } from '../../shared/workspace/identity/floating-workspace-worktree'
import { requireLocalRuntimeFileRoute } from '../runtime/files/file-target'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { LanguageNavigationService } from './language-navigation-service'

export const LANGUAGE_NAVIGATION_UNAVAILABLE = { kind: 'unavailable' } as const

export async function queryWorkspaceLanguageNavigation(
  service: LanguageNavigationService,
  runtime: Pick<OrcaRuntimeService, 'resolveRuntimeFileTarget'>,
  clientId: string,
  input: LanguageNavigationServerQuery,
  provider: Parameters<LanguageNavigationService['query']>[0]['provider'],
  signal?: AbortSignal
): Promise<LanguageNavigationResult> {
  const selector = input.workspaceId.startsWith('id:')
    ? input.workspaceId
    : `id:${input.workspaceId}`
  if (isFloatingWorkspaceSelector(selector) || signal?.aborted) {
    return LANGUAGE_NAVIGATION_UNAVAILABLE
  }
  const target = await runtime.resolveRuntimeFileTarget(selector)
  requireLocalRuntimeFileRoute(target)
  return service.query(
    { ...input, workspaceRoot: target.worktree.path, clientId, provider },
    signal
  )
}
