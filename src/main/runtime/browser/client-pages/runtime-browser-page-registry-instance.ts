import { RuntimeBrowserPageRegistry } from './runtime-browser-page-registry'

/** Key by runtime object identity only; host types need no common member and this module reads no runtime state. */
const registries = new WeakMap<WeakKey, RuntimeBrowserPageRegistry>()

export function getRuntimeBrowserPageRegistry(runtime: WeakKey): RuntimeBrowserPageRegistry {
  let registry = registries.get(runtime)
  if (!registry) {
    registry = new RuntimeBrowserPageRegistry()
    registries.set(runtime, registry)
  }
  return registry
}
