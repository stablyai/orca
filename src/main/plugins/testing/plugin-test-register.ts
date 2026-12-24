/** `node --import orca-test-register.mjs`: installs the plugin test hooks shipped beside it. */
import * as nodeModule from 'node:module'

type NextHook<Context, Result> = (target: string, context?: Partial<Context>) => Result

const hooksUrl = new URL('./orca-test-hooks.mjs', import.meta.url).href
const registerIsDeprecated = Number(process.versions.node.split('.')[0]) >= 26

type HookContext = { importAttributes?: unknown }

function asSyncImportHook<Context extends HookContext, Result>(
  hook: (target: string, context: Context, next: NextHook<Context, Result>) => Result
): typeof hook {
  const importHook: typeof hook = (target, context, next) => {
    // Why `importAttributes`: Node sets it on ESM imports and omits it on CJS `require()`,
    // so custom `--conditions` or hooks adding `require` cannot misclassify an import.
    if (context.importAttributes === undefined) {
      return next(target, context)
    }
    try {
      return hook(target, context, next)
    } catch (error) {
      if (error instanceof Error) {
        Error.captureStackTrace(error, importHook)
      }
      throw error
    }
  }
  return importHook
}

if (registerIsDeprecated) {
  const { resolve, load } = await import(hooksUrl)
  nodeModule.registerHooks({ resolve: asSyncImportHook(resolve), load: asSyncImportHook(load) })
} else {
  nodeModule.register(hooksUrl)
}
