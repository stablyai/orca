import { NO_MODULE_EXPORTS } from './ecmascript-module-exports'
import { findPluginGrammarSpec } from './language-grammar-registry'
import { queries, type NavigationRequest, type QueryName } from './navigation-queries'

type Pending = { resolve: (value: unknown) => void; fail: () => void }
const pending = new Map<number, Pending>()
let worker: Worker | undefined
let nextId = 0
let idleTimer: ReturnType<typeof setTimeout> | undefined
/** Plugin grammars the current worker holds. */
const sentGrammars = new Set<string>()

function stopWorker(): void {
  clearTimeout(idleTimer)
  worker?.terminate()
  worker = undefined
  sentGrammars.clear()
  for (const job of pending.values()) {
    job.fail()
  }
  pending.clear()
}

function startWorker(): Worker {
  const instance = new Worker(new URL('./navigation.worker.ts', import.meta.url), {
    type: 'module'
  })
  instance.onerror = instance.onmessageerror = () => {
    if (worker === instance) {
      stopWorker()
    }
  }
  instance.onmessage = ({
    data
  }: MessageEvent<{ id: number; result: unknown; failed?: boolean }>) => {
    const job = pending.get(data.id)
    if (!job) {
      return
    }
    pending.delete(data.id)
    if (data.failed) {
      job.fail()
    } else {
      job.resolve(data.result)
    }
    if (pending.size === 0) {
      idleTimer = setTimeout(stopWorker, 60_000)
    }
  }
  return instance
}

function query<K extends QueryName>(
  name: K,
  fallback: Awaited<ReturnType<(typeof queries)[K]>>
): (typeof queries)[K]
function query(name: QueryName, fallback: unknown) {
  if (typeof window === 'undefined') {
    return queries[name]
  }
  return async (...args: NavigationRequest['args']) => {
    const plugin = findPluginGrammarSpec(args[0])
    const source = await plugin?.load()
    if (plugin && !source) {
      return fallback
    }
    return new Promise((resolve) => {
      const id = ++nextId
      clearTimeout(idleTimer)
      const timeout = setTimeout(stopWorker, 30_000)
      const finish = (value: unknown): void => {
        clearTimeout(timeout)
        resolve(value)
      }
      pending.set(id, { resolve: finish, fail: () => finish(fallback) })
      try {
        worker ??= startWorker()
        if (plugin && source && !sentGrammars.has(plugin.id)) {
          sentGrammars.add(plugin.id)
          worker.postMessage({
            id: 0,
            name: 'addPluginGrammar',
            args: [plugin.id, source]
          } satisfies NavigationRequest)
        }
        worker.postMessage({ id, name, args } satisfies NavigationRequest)
      } catch {
        stopWorker()
      }
    })
  }
}

export const collectDocumentHighlightsForSymbol = query('collectDocumentHighlightsForSymbol', null)
export const findDocumentHighlightAtPosition = query('findDocumentHighlightAtPosition', null)
export const findLinkedJsxTagRangesInText = query('findLinkedJsxTagRangesInText', null)
export const findAllDefinitionsInText = query('findAllDefinitionsInText', [])
export const findIdentifierOccurrencesInText = query('findIdentifierOccurrencesInText', [])
export const isIdentifierAtPosition = query('isIdentifierAtPosition', false)
export const findDefinitionsInText = query('findDefinitionsInText', [])
export const findCommonJsExport = query('findCommonJsExport', null)
export const readModuleExports = query('readModuleExports', NO_MODULE_EXPORTS)
export const findDeclaringFilePaths = query('findDeclaringFilePaths', [])

export const findPythonReexportAlias = query('findPythonReexportAlias', null)
export const scanSameFileDefinitions = query('scanSameFileDefinitions', {
  sites: [],
  importStatementsText: null
})
