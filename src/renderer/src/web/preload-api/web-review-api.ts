import type { PreloadApi } from '../../../../preload/api-types'
import { createFallbackProxy } from './web-fallback-api'
import { noopUnsubscribe } from './web-storage'
import { callRuntimeResult } from '../runtime/client/web-runtime-calls'
import { mapRepoPathArg } from '@/runtime/source-control/forge/runtime-repo-selector-params'
import { repoHooksCheckWakeParams } from '../../../../shared/workspace-setup/hooks/repo-hooks-check-wake'
import { toRuntimeRepoIdSelector } from '../../../../shared/repository/repo-selector'

export function createRuntimeNamespaceApi(prefix: string): never {
  return createFallbackProxy([prefix], (path, args) => {
    const name = path.at(-1) ?? ''
    // IPC event listeners are desktop-only; remote updates arrive over runtime clientEvents.
    if (/^on[A-Z]/.test(name)) {
      return noopUnsubscribe
    }
    const method = `${prefix}.${name}`
    return callRuntimeResult(method, mapRuntimeNamespaceArg(prefix, args[0]))
  })
}

export function createHooksApi(): NonNullable<Partial<PreloadApi>['hooks']> {
  return {
    check: async ({ repoId, background, createSource }) =>
      callRuntimeResult('repo.hooksCheck', {
        repo: toRuntimeRepoIdSelector(repoId),
        ...repoHooksCheckWakeParams(background),
        ...(createSource ? { createSource } : {})
      }),
    inspectSetupScriptImports: async ({ repoId }) =>
      callRuntimeResult('repo.setupScriptImports', { repo: toRuntimeRepoIdSelector(repoId) }),
    readIssueCommand: async ({ repoId, wakeWslDistro, kind }) =>
      callRuntimeResult(kind === 'review' ? 'repo.reviewCommandRead' : 'repo.issueCommandRead', {
        repo: toRuntimeRepoIdSelector(repoId),
        ...(wakeWslDistro ? { wakeWslDistro } : {})
      }),
    writeIssueCommand: async ({ repoId, content, wakeWslDistro, kind }) => {
      await callRuntimeResult(
        kind === 'review' ? 'repo.reviewCommandWrite' : 'repo.issueCommandWrite',
        {
          repo: toRuntimeRepoIdSelector(repoId),
          content,
          ...(wakeWslDistro ? { wakeWslDistro } : {})
        }
      )
    }
  }
}

export function mapRuntimeNamespaceArg(prefix: string, args: unknown): unknown {
  if (prefix !== 'hostedReview') {
    return args
  }
  return mapRepoPathArg(args)
}
