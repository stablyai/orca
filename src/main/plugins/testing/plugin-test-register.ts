/** `node --require`/`--import orca-test-register.mjs`: installs the plugin test hooks shipped beside it. */
import * as nodeModule from 'node:module'
import { load, resolve } from './plugin-test-hooks'

type NextHook<Context, Result> = (target: string, context?: Partial<Context>) => Result

const hooksUrl = new URL('./orca-test-hooks.mjs', import.meta.url).href
const registerIsDeprecated = Number(process.versions.node.split('.')[0]) >= 26

function isRequireCall(conditions: readonly string[]): boolean {
  const requireIndex = conditions.indexOf('require')
  const importIndex = conditions.indexOf('import')
  // Why compare indices: `--conditions` appends and hooks may prepend, so `require` before `import` identifies CJS.
  return requireIndex !== -1 && (importIndex === -1 || requireIndex < importIndex)
}

function asSyncImportHook<Context extends { conditions: string[] }, Result>(
  hook: (target: string, context: Context, next: NextHook<Context, Result>) => Result
): typeof hook {
  const importHook: typeof hook = (target, context, next) => {
    if (isRequireCall(context.conditions)) {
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
  nodeModule.registerHooks({
    resolve: asSyncImportHook<nodeModule.ResolveHookContext, nodeModule.ResolveFnOutput>(
      (specifier, context, next) => resolve(specifier, context, next)
    ),
    load: asSyncImportHook<nodeModule.LoadHookContext, nodeModule.LoadFnOutput>(
      (url, context, next) => load(url, context, next)
    )
  })
} else {
  nodeModule.register(hooksUrl)
}
