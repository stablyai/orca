import type * as Monaco from 'monaco-editor'
import type { LanguageNavigationQuery } from '../../../../../shared/language-navigation/language-navigation-contract'

export async function fallbackMonacoLanguageNavigation(
  monaco: typeof Monaco,
  kind: LanguageNavigationQuery['kind'],
  model: Monaco.editor.ITextModel,
  position: Monaco.Position,
  token: Monaco.CancellationToken,
  context?: Monaco.languages.ReferenceContext
): Promise<Monaco.languages.Location[] | undefined> {
  const language = model.getLanguageId()
  if (kind === 'implementation' || (language !== 'typescript' && language !== 'javascript')) {
    return
  }
  const { typescript } = monaco
  const getWorker =
    language === 'javascript' ? typescript.getJavaScriptWorker : typescript.getTypeScriptWorker
  const [worker, { LibFiles, ReferenceAdapter, DefinitionAdapter }] = await Promise.all([
    getWorker(),
    import('monaco-editor/esm/vs/language/typescript/languageFeatures.js')
  ])
  const files = new LibFiles(worker)
  if (kind === 'definition') {
    return new DefinitionAdapter(files, worker).provideDefinition(model, position, token)
  }
  return context
    ? ((await new ReferenceAdapter(files, worker).provideReferences(
        model,
        position,
        context,
        token
      )) ?? undefined)
    : undefined
}
