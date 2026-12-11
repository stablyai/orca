type ActiveWebEnvironmentRef = { id: string }

type ActiveWebEnvironmentReader = () => ActiveWebEnvironmentRef | null

let readActiveEnvironment: ActiveWebEnvironmentReader = () => null

/** Registered by web-runtime-session when the paired web client loads; desktop stays off the web graph. */
export function registerActiveWebEnvironmentReader(reader: ActiveWebEnvironmentReader): void {
  readActiveEnvironment = reader
}

export function readActiveWebEnvironmentOrNull(): ActiveWebEnvironmentRef | null {
  return readActiveEnvironment()
}
