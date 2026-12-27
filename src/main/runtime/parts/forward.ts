import { RUNTIME_API } from './runtime-api'
import type { RuntimeParts } from './runtime-part-list'

/** Offers the parts' public names on the service. */
export function forwardParts(service: object, parts: RuntimeParts): void {
  let name: keyof typeof RUNTIME_API
  for (name in RUNTIME_API) {
    forward(service, parts[name], RUNTIME_API[name])
  }
}

/** A field stays the part's own, so assigning it here changes the part. */
function forward(service: object, part: object, names: readonly string[]): void {
  for (const name of names) {
    Object.defineProperty(
      service,
      name,
      isMethod(part, name)
        ? { configurable: true, writable: true, value: callThrough(part, name) }
        : {
            configurable: true,
            enumerable: true,
            get: () => Reflect.get(part, name),
            set: (value) => Reflect.set(part, name, value)
          }
    )
  }
}

/** Looked up at each call, so a method replaced on the part is replaced for every caller. */
function callThrough(part: object, name: string): (...args: unknown[]) => unknown {
  return (...args) => Reflect.apply(Reflect.get(part, name), part, args)
}

/** Looks at descriptors only: reading a getter here would run it while the runtime is being built. */
function isMethod(part: object, name: string): boolean {
  const own = Object.getOwnPropertyDescriptor(part, name)
  const inherited = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(part), name)
  return !own && typeof inherited?.value === 'function'
}
