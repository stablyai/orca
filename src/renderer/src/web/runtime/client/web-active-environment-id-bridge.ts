// Zero-import bridge so desktop boot does not statically pull web-runtime-session (tweetnacl / @noble/hashes).
let readActiveWebEnvironmentId: () => string | undefined = () => undefined

export function registerActiveWebEnvironmentIdReader(reader: () => string | undefined): void {
  readActiveWebEnvironmentId = reader
}

export function getActiveWebEnvironmentId(): string | undefined {
  return readActiveWebEnvironmentId()
}
