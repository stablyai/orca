import { registerHooks } from 'node:module'

// The app's sources import one another without extensions, as its bundler resolves them. Node strips the
// types of a `.ts` file itself; this lets a check load the shared sources the native models are built from.
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context)
    } catch (error) {
      if (error?.code !== 'ERR_MODULE_NOT_FOUND' || !specifier.startsWith('.')) {
        throw error
      }
      return nextResolve(`${specifier}.ts`, context)
    }
  }
})
