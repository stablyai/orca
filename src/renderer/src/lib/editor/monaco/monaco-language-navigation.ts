import type * as Monaco from 'monaco-editor'
import { useAppStore } from '@/store/index'
import {
  resolveEditorModelOwner,
  resolvedEditorModelOwnerKey
} from '@/components/editor/model-lifetime/identity/editor-model-owner'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { ORCAD_TYPESCRIPT_LANGUAGE_SERVER_ID } from '../../../../../shared/remote-runtime/orcad-distribution/orcad-typescript-plugin-artifacts'
import type {
  LanguageNavigationProviderMetadata,
  LanguageNavigationQuery,
  LanguageNavigationRelease,
  LanguageNavigationResult
} from '../../../../../shared/language-navigation/language-navigation-contract'
import { fallbackMonacoLanguageNavigation } from './monacoLanguageNavigationFallback'
import { installMonacoLanguageDiagnostics } from './monacoLanguageDiagnostics'
import { installMonacoTypeScriptAutoImports } from './monacoTypeScriptAutoImports'
import { installMonacoLanguageNavigationLocations } from './monaco-language-navigation-locations'
import {
  captureMonacoLanguageNavigationDocuments,
  getMonacoLanguageNavigationScope,
  type MonacoLanguageNavigationScope
} from './monaco-language-navigation-scope'

function normalizeProviders(
  providers: LanguageNavigationProviderMetadata[]
): LanguageNavigationProviderMetadata[] {
  return providers.map(({ id, revision, documents, diagnostics }) => {
    const entries = Object.entries(documents)
      .map(([extension, language]) => [extension.toLowerCase(), language] as const)
      .filter(([extension]) => /^\.[a-z0-9.]+$/u.test(extension))
      .sort(([a], [b]) => b.length - a.length || a.localeCompare(b))
    return {
      id,
      revision,
      diagnostics,
      documents: Object.fromEntries(entries),
      extensions: entries.map(([extension]) => extension)
    }
  })
}

function navigationLanguage(
  provider: LanguageNavigationProviderMetadata,
  path: string
): string | undefined {
  const lowerPath = path.toLowerCase()
  const extension = provider.extensions.find((candidate) => lowerPath.endsWith(candidate))
  return extension && provider.documents[extension]
}

export function installMonacoLanguageNavigation(monaco: typeof Monaco): () => void {
  const plugins = window.api?.plugins
  if (
    !plugins?.languageServersList ||
    !plugins.languageNavigationQuery ||
    !plugins.languageNavigationCancel
  ) {
    return () => {}
  }
  const { languageServersList, languageNavigationQuery, languageNavigationCancel } = plugins
  const locations = installMonacoLanguageNavigationLocations(monaco)
  const selectors: Monaco.IDisposable[] = []
  let providers: LanguageNavigationProviderMetadata[] = []
  const openScopes = new Map<string, { ownerKey: string; workspace: LanguageNavigationRelease }>()
  const releaseScope = (key: string, workspace: LanguageNavigationRelease): void => {
    openScopes.delete(key)
    void plugins.languageNavigationRelease?.(workspace).catch(() => undefined)
  }
  const stopWatchingFiles = useAppStore.subscribe((state, previous) => {
    if (state.openFiles === previous.openFiles) {
      return
    }
    for (const [key, { ownerKey, workspace }] of openScopes) {
      const hasOpenSource = state.openFiles.some(
        (file) =>
          file.mode === 'edit' &&
          file.worktreeId === workspace.workspaceId &&
          !file.pendingOwnerMigration &&
          providers.some((provider) => navigationLanguage(provider, file.filePath)) &&
          resolvedEditorModelOwnerKey(resolveEditorModelOwner(file, state)) === ownerKey
      )
      if (!hasOpenSource) {
        releaseScope(key, workspace)
      }
    }
  })
  let refreshSequence = 0
  let registeredExtensions: string[] = []
  let disposed = false
  async function queryWorkspace(
    model: Monaco.editor.ITextModel,
    scope: MonacoLanguageNavigationScope,
    provider: LanguageNavigationProviderMetadata,
    languageId: string,
    query: Pick<
      LanguageNavigationQuery,
      'kind' | 'position' | 'includeDeclaration' | 'completionId'
    >,
    signal: AbortSignal
  ): Promise<
    | {
        result: LanguageNavigationResult
        documents: ReturnType<typeof captureMonacoLanguageNavigationDocuments>
      }
    | undefined
  > {
    const revision = JSON.stringify(provider)
    const modelVersion = model.getVersionId()
    const requestId = createNonSecureContextUuid()
    const workspace = {
      workspaceId: scope.file.worktreeId,
      runtimeEnvironmentId: scope.operation.provenance.generation.route.runtimeEnvironmentId,
      expectedEnvironmentPairingRevision:
        scope.operation.provenance.generation.runtimePairingRevision
    }
    const documents = captureMonacoLanguageNavigationDocuments(
      scope,
      model,
      monaco,
      (path) => navigationLanguage(provider, path),
      languageId
    )
    if (!documents) {
      return { result: { kind: 'unavailable' }, documents }
    }
    openScopes.set(JSON.stringify(workspace), { ownerKey: scope.ownerKey, workspace })
    const cancel = (): void => {
      void languageNavigationCancel({ requestId }).catch(() => undefined)
    }
    if (signal.aborted) {
      return undefined
    }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      const result = await languageNavigationQuery({
        ...workspace,
        ...query,
        providerId: provider.id,
        relativePath: scope.relativePath,
        documents: [...documents.values()],
        requestId
      }).catch(() => ({ kind: 'unavailable' }) as const)
      if (
        disposed ||
        signal.aborted ||
        model.isDisposed() ||
        // Monaco can insert the candidate while resolving and guards the pending extra edits.
        (query.kind !== 'completionResolve' && model.getVersionId() !== modelVersion) ||
        revision !==
          JSON.stringify(
            providers.find(
              (candidate) =>
                (!query.kind.startsWith('completion') || candidate.id === provider.id) &&
                (query.kind !== 'diagnostic' || candidate.diagnostics) &&
                navigationLanguage(candidate, model.uri.path)
            )
          )
      ) {
        return undefined
      }
      scope.operation.assertCurrent()
      return { result, documents }
    } catch {
      // The editor or language server can outlive its workspace authority.
      return undefined
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }

  const autoImports = installMonacoTypeScriptAutoImports(monaco, async (model, input, signal) => {
    const provider = providers.find(({ id }) => id === ORCAD_TYPESCRIPT_LANGUAGE_SERVER_ID)
    const scope = provider && getMonacoLanguageNavigationScope(model)
    const language = provider && scope && navigationLanguage(provider, scope.file.filePath)
    return provider && scope && language
      ? (await queryWorkspace(model, scope, provider, language, input, signal))?.result
      : undefined
  })

  const diagnostics = installMonacoLanguageDiagnostics(
    monaco,
    (model) =>
      providers.some(
        (provider) => provider.diagnostics && navigationLanguage(provider, model.uri.path)
      ),
    async (model, signal) => {
      const provider = providers.find(
        (candidate) => candidate.diagnostics && navigationLanguage(candidate, model.uri.path)
      )
      const scope = provider && getMonacoLanguageNavigationScope(model)
      const languageId = provider && scope && navigationLanguage(provider, scope.file.filePath)
      if (provider && scope && languageId) {
        return (
          await queryWorkspace(model, scope, provider, languageId, { kind: 'diagnostic' }, signal)
        )?.result
      }
      return undefined
    }
  )

  async function query(
    kind: LanguageNavigationQuery['kind'],
    model: Monaco.editor.ITextModel,
    position: Monaco.Position,
    token: Monaco.CancellationToken,
    context?: Monaco.languages.ReferenceContext
  ): Promise<Monaco.languages.Location[] | undefined> {
    if (token.isCancellationRequested || model.isDisposed()) {
      return
    }
    const provider = providers.find((candidate) => navigationLanguage(candidate, model.uri.path))
    const scope = provider && getMonacoLanguageNavigationScope(model)
    const languageId = provider && scope && navigationLanguage(provider, scope.file.filePath)
    if (provider && scope && languageId) {
      const abort = new AbortController()
      const cancellation = token.onCancellationRequested(() => abort.abort())
      const response = await queryWorkspace(
        model,
        scope,
        provider,
        languageId,
        {
          position: { line: position.lineNumber - 1, character: position.column - 1 },
          kind,
          includeDeclaration: context?.includeDeclaration
        },
        abort.signal
      ).finally(() => cancellation.dispose())
      if (!response) {
        return
      }
      const { result, documents } = response
      if (result.kind === 'ok' && documents) {
        const currentLocations = locations.toLocations(scope, model, result.locations, documents)
        if (kind !== 'definition' || currentLocations.length > 0) {
          return currentLocations
        }
      }
    }
    try {
      return await fallbackMonacoLanguageNavigation(monaco, kind, model, position, token, context)
    } catch {
      // Monaco's worker may have retired when its last model closed.
      return undefined
    }
  }

  const refresh = async (): Promise<void> => {
    const sequence = ++refreshSequence
    let next: LanguageNavigationProviderMetadata[]
    try {
      next = normalizeProviders(await languageServersList())
    } catch {
      return
    }
    if (disposed || sequence !== refreshSequence) {
      return
    }
    const catalogChanged = JSON.stringify(providers) !== JSON.stringify(next)
    providers = next
    if (catalogChanged) {
      diagnostics.refresh()
    }
    const extensions = [...new Set(providers.flatMap((provider) => provider.extensions))].sort()
    if (extensions.join(',') === registeredExtensions.join(',')) {
      return
    }
    registeredExtensions = extensions
    for (const subscription of selectors.splice(0)) {
      subscription.dispose()
    }
    const selector = extensions.flatMap((extension) =>
      ['file', 'vscode-remote'].map((scheme) => ({
        scheme,
        pattern: `**/*${extension.replace(/[a-z]/g, (char) => `[${char}${char.toUpperCase()}]`)}`,
        exclusive: true
      }))
    )
    if (selector.length > 0) {
      // Monaco otherwise merges the worktree result with its sandbox worker's open-model results.
      selectors.push(
        monaco.languages.registerReferenceProvider(selector, {
          provideReferences: (model, position, context, token) =>
            query('references', model, position, token, context)
        }),
        monaco.languages.registerDefinitionProvider(selector, {
          provideDefinition: (model, position, token) => query('definition', model, position, token)
        }),
        monaco.languages.registerImplementationProvider(selector, {
          provideImplementation: (model, position, token) =>
            query('implementation', model, position, token)
        })
      )
    }
  }

  const stopWatching = plugins.onChanged(() => void refresh())
  void refresh()
  return () => {
    disposed = true
    autoImports.dispose()
    diagnostics.dispose()
    stopWatching()
    stopWatchingFiles()
    for (const [key, { workspace }] of openScopes) {
      releaseScope(key, workspace)
    }
    selectors.forEach((subscription) => subscription.dispose())
    locations.dispose()
  }
}
