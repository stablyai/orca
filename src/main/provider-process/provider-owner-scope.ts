type ProviderOwnerLaunch = { file: string; args: string[]; env: Record<string, string> }
export type ProviderOwnerScope = (
  file: string,
  args: string[],
  env: Record<string, string>
) => ProviderOwnerLaunch
type PrepareProviderOwnerScope = (
  env: NodeJS.ProcessEnv
) => Promise<ProviderOwnerScope | undefined> | null

let ownerScope: ProviderOwnerScope | null = null
let prepareOwnerScope: PrepareProviderOwnerScope | undefined

/** Linux hosts install the terminal slice here so native owners leave the app's and daemon's cgroup. */
export function installProviderOwnerScope(
  wrap: ProviderOwnerScope | null,
  prepare?: PrepareProviderOwnerScope
): void {
  ownerScope = wrap
  prepareOwnerScope = prepare
}

export function getProviderOwnerScope(): ProviderOwnerScope | null {
  return ownerScope
}

export function getPrepareProviderOwnerScope(): PrepareProviderOwnerScope | undefined {
  return prepareOwnerScope
}
