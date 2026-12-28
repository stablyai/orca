export function unstubbed(member: string): () => never {
  return () => {
    throw new Error(`runtime store fake does not stub ${member}`)
  }
}

/** Adds the missing half to `target` itself, so a test that later stubs a member still reaches the runtime. */
export function fillMissing(target: object, defaults: object): void {
  for (const [name, value] of Object.entries(defaults)) {
    if (Reflect.get(target, name) === undefined) {
      Object.assign(target, { [name]: value })
    }
  }
}
