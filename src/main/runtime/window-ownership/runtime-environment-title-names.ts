import { listEnvironments } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import { watchRuntimeEnvironmentRegistry } from '../../ipc/runtime-environments/catalog/runtime-environment-preference'

export type RuntimeEnvironmentTitleNames = {
  readonly get: (environmentId: string) => string | undefined
  /** Reads saved-server names now and after every registry write; `onChanged` runs when one differs. */
  watch(userDataPath: string, onChanged: () => void): () => void
}

export function createRuntimeEnvironmentTitleNames(): RuntimeEnvironmentTitleNames {
  let namesById: ReadonlyMap<string, string> = new Map()
  return {
    get: (environmentId) => namesById.get(environmentId),
    watch(userDataPath, onChanged) {
      let generation = 0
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
      void refresh()
      const stopWatch = watchRuntimeEnvironmentRegistry(
        userDataPath,
        () => void refresh(),
        'Window title names'
      )
      return () => {
        generation += 1
        stopWatch()
      }
    }
  }
}
