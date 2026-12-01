import { Store } from '../../loading-store/store'
import {
  prepareProfileStateStore,
  type ProfileStateStoreFactoryOptions,
  type ProfileStateStoreFactoryResult
} from './profile-state-store-factory'
import {
  ProfileStateWorkerAuthority,
  type ProfileStateWorkerAuthorityOptions
} from '../profile-state-worker-authority'

/** Publish state only after a worker owns its exact bootstrap revision. */
export async function createLiveProfileStateStore(
  options: ProfileStateStoreFactoryOptions,
  workerOptions: ProfileStateWorkerAuthorityOptions = {},
  signal?: AbortSignal
): Promise<ProfileStateStoreFactoryResult> {
  signal?.throwIfAborted()
  const { initialState: initial, ...prepared } = prepareProfileStateStore(options)

  // Consume before retirement to preserve the bootstrap revision fence.
  const parsed = initial.takeParsedState?.()
  const serializedState = initial.serializedState
  const authority = new ProfileStateWorkerAuthority(
    initial.authority.retireForWorker(),
    workerOptions
  )
  const canceled = Promise.withResolvers<never>()
  const abort = (): void => {
    // Terminate the speculative thread; racing readiness alone would leak a live writer.
    void authority
      .abort()
      .catch((error: unknown) =>
        console.error('[persistence] Failed to abort the speculative writer:', error)
      )
    canceled.reject(signal?.reason)
  }
  signal?.addEventListener('abort', abort, { once: true })
  try {
    await Promise.race([authority.ready, canceled.promise])
    signal?.throwIfAborted()
    const initialAuthorityState = initial.takeParsedState
      ? { authority, takeParsedState: () => parsed }
      : { authority, serializedState }
    return {
      ...prepared,
      store: new Store({
        dataFile: options.dataFile,
        profileId: options.profileId,
        deferProfileBindings: options.deferProfileBindings,
        storageAuthority: options.storageAuthority,
        initializeHomeWorkspace: options.initializeHomeWorkspace,
        profileStateAuthority: authority,
        initialAuthorityState: {
          ...initialAuthorityState,
          unboundPaneAliases: initial.unboundPaneAliases
        }
      })
    }
  } catch (error) {
    try {
      await authority.abort()
    } catch (closeError) {
      console.error('[persistence] Failed to close a refused profile writer:', closeError)
    }
    throw error
  } finally {
    signal?.removeEventListener('abort', abort)
  }
}
