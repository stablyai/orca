import { parse } from 'es-module-lexer'
import { transformPluginSourceWithMappings } from '../../source-loading/plugin-source-sucrase-transform'
import type { PluginSourceTranspiled } from './plugin-source-transpile-protocol'
import { errorMessage } from '../../../../shared/errors/error-message'

/** Types and JSX removed with lines kept (sucrase), plus the module's static import specifiers. */
export function transpilePluginSource(
  relativePath: string,
  source: string
): PluginSourceTranspiled {
  try {
    const { code, rawCode, mappings } = transformPluginSourceWithMappings(relativePath, source)
    const imports = parse(rawCode)[0].flatMap((entry) =>
      // `specifier` is absent (or a template glob) for `import(expression)`, which resolves at run time like a URL.
      entry.type === 'import-meta' ||
      entry.specifier === undefined ||
      (entry.type === 'dynamic' && entry.glob)
        ? []
        : [{ start: entry.start, end: entry.end, specifier: entry.specifier }]
    )
    return { ok: true, code, mappings, imports }
  } catch (error) {
    return { ok: false, message: errorMessage(error) }
  }
}
