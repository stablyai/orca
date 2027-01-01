import { listEnvironments } from '#shared/remote-runtime/host-store/runtime-environment-store'

export function createRuntimeEnvironmentTitleNames(): {
  readonly get: (environmentId: string) => string | undefined
  readonly refresh: () => void
  readonly watch: (userDataPath: string, onChanged: () => void) => () => void
} {
  let namesById: ReadonlyMap<string, string> = new Map()
  let generation = 0
  let refreshCurrent = (): void => {}
  return {
    get: (environmentId) => namesById.get(environmentId),
    refresh: () => refreshCurrent(),
    // Reads saved server names now and on each refresh; titles are rebuilt only when a name changed.
    watch(userDataPath, onChanged) {
      const refresh = async (): Promise<void> => {
        const current = ++generation
        try {
          const environments = await listEnvironments(userDataPath)
          const next = new Map(environments.map(({ id, name }) => [id, name]))
          if (
            current !== generation ||
            (next.size === namesById.size &&
              [...next].every(([id, name]) => namesById.get(id) === name))
          ) {
            return
          }
          namesById = next
          onChanged()
        } catch (error) {
          console.warn('[window-title] Saved server names could not be refreshed:', error)
        }
      }
      const run = (): void => void refresh()
      refreshCurrent = run
      run()
      return () => {
        if (refreshCurrent === run) {
          refreshCurrent = () => {}
          generation += 1
        }
      }
    }
  }
}
