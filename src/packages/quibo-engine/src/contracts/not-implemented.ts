export class NotImplementedError extends Error {
  constructor(member: string) {
    super(`Not implemented yet: ${member}`)
    this.name = 'NotImplementedError'
  }
}

/** Placeholder for a module whose ticket has not landed: constructs fine, throws when called. */
export function notImplemented<T extends object>(module: string): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the Proxy answers every member of T by throwing
  return new Proxy({} as T, {
    get(_target, member) {
      if (typeof member !== 'string' || member === 'then') {
        return undefined
      }
      return () => {
        throw new NotImplementedError(`${module}.${member}`)
      }
    }
  })
}
