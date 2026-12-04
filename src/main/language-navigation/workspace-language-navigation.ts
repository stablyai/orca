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
    return service.query(query, signal)
  }
  const [types, lint] = await Promise.all([
    service.query(query, signal),
    queryProjectOxlint(service, query, signal).catch(() => undefined)
  ])
  return types.kind === 'diagnostics' && lint?.kind === 'diagnostics'
    ? { kind: 'diagnostics', items: [...types.items, ...lint.items].slice(0, 1_000) }
    : types
}

async function queryProjectOxlint(
  service: LanguageNavigationService,
  query: Parameters<LanguageNavigationService['query']>[0],
  signal?: AbortSignal
): Promise<LanguageNavigationResult | undefined> {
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
