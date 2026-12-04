import { realpath } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import {
  findProjectToolBinary,
  findProjectToolConfig,
  projectToolDirectories
} from '../editor/projectTool'
import { ORCAD_TYPESCRIPT_NAVIGATION_PLUGIN_KEY } from '../../shared/remote-runtime/orcad-distribution/orcad-typescript-plugin-artifacts'
import { workspaceDocumentUri } from './language-navigation-paths'
import type {
  LanguageNavigationResult,
  LanguageNavigationServerQuery
} from '../../shared/language-navigation/language-navigation-contract'
import { isFloatingWorkspaceSelector } from '../../shared/workspace/identity/floating-workspace-worktree'
import { requireLocalRuntimeFileRoute } from '../runtime/files/file-target'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type {
  LanguageNavigationService,
  LanguageNavigationServiceQuery
} from './language-navigation-service'
import { throwIfSignalAborted } from '../../shared/concurrency/abort-signal-reason'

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
  if (
    isFloatingWorkspaceSelector(selector) ||
    signal?.aborted ||
    (input.kind === 'diagnostic' && !provider.diagnostics)
  ) {
    return LANGUAGE_NAVIGATION_UNAVAILABLE
  }
  const target = await runtime.resolveRuntimeFileTarget(selector)
  requireLocalRuntimeFileRoute(target)
  const query = { ...input, workspaceRoot: target.worktree.path, clientId, provider }
  if (
    input.kind !== 'diagnostic' ||
    provider.id !== `${ORCAD_TYPESCRIPT_NAVIGATION_PLUGIN_KEY}/typescript`
  ) {
    const result = await service.query(query, signal)
    return result.kind === 'diagnostics-pending' ? LANGUAGE_NAVIGATION_UNAVAILABLE : result
  }
  const [typeCheck, lintCheck] = await Promise.allSettled([
    Promise.resolve().then(() => service.query(query, signal)),
    queryProjectOxlint(service, query, signal)
  ])
  if (signal) {
    throwIfSignalAborted(signal)
  }
  const types = typeCheck.status === 'fulfilled' ? typeCheck.value : undefined
  const lint = lintCheck.status === 'fulfilled' ? lintCheck.value : undefined
  if (types?.kind !== 'diagnostics' && !lint) {
    return LANGUAGE_NAVIGATION_UNAVAILABLE
  }
  const items = types?.kind === 'diagnostics' ? types.items : 'unavailable'
  if (lint?.kind === 'diagnostics-pending') {
    return { kind: 'diagnostics', items, lint: 'pending' }
  }
  return lint?.kind === 'diagnostics'
    ? { kind: 'diagnostics', items, lint: lint.items }
    : { kind: 'diagnostics', items }
}

async function queryProjectOxlint(
  service: LanguageNavigationService,
  query: LanguageNavigationServiceQuery,
  signal?: AbortSignal
) {
  const workspaceRoot = await realpath(query.workspaceRoot)
  const uri = await workspaceDocumentUri(workspaceRoot, query.relativePath)
  if (!uri || signal?.aborted) {
    return undefined
  }
  const directories = projectToolDirectories(workspaceRoot, fileURLToPath(uri))
  const configs = await Promise.all(
    directories.map((directory) =>
      findProjectToolConfig(directory, ['.oxlintrc.json', '.oxlintrc.jsonc'])
    )
  )
  const command = configs.some(Boolean) && (await findProjectToolBinary('oxlint', directories))
  if (!command || signal?.aborted) {
    return undefined
  }
  return service.query(
    {
      ...query,
      workspaceRoot,
      documents: query.documents.filter(({ relativePath }) => relativePath === query.relativePath),
      provider: {
        id: `${query.provider.id}/oxlint`,
        command,
        args: ['--lsp'],
        documents: query.provider.documents,
        diagnostics: true,
        publishesDiagnostics: true,
        ownerProviderId: query.provider.id
      }
    },
    signal
  )
}
