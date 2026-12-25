import type { OrcaRuntimeService } from '../orca-runtime'

/** The service's own signatures for the names a part takes over, so that a part cannot change one unnoticed. */
export type RuntimeApi<Names extends readonly (keyof OrcaRuntimeService)[]> = Pick<
  OrcaRuntimeService,
  Names[number]
>

/** Offers a part's public names on the service, for callers that do not name the part yet. */
export function forward<Part extends object>(
  service: object,
  part: Part,
  names: readonly (keyof Part)[]
): void {
  for (const name of names) {
    const method = prototypeMethod(part, name)
    Object.defineProperty(
      service,
      name,
      method
        ? { configurable: true, writable: true, value: method.bind(part) }
        : {
            configurable: true,
            enumerable: true,
            get: () => part[name],
            set: (value) => {
              part[name] = value
            }
          }
    )
  }
}

/** Looks at descriptors only: reading a getter here would run it while the runtime is being built. */
function prototypeMethod(part: object, name: PropertyKey): ((...args: never[]) => unknown) | null {
  const own = Object.getOwnPropertyDescriptor(part, name)
  const inherited = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(part), name)
  return !own && typeof inherited?.value === 'function' ? inherited.value : null
}
