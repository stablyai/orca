import type {
  WorkerThreadChildRequest,
  WorkerThreadProviderOwnerSpec
} from './worker-thread-child-process-protocol'

export function workerProviderOwnerCancelError(admission: boolean): Error {
  return admission
    ? Object.assign(
        new Error(
          'storage_admission_denied:canceled:Storage admission canceled before worker spawn'
        ),
        { code: 'STORAGE_ADMISSION_DENIED', terminal: true }
      )
    : new Error('Provider launch canceled')
}

export function postProviderOwnerRequest(
  id: number,
  spec: WorkerThreadProviderOwnerSpec,
  signal: AbortSignal | undefined,
  getWorker: () => { postMessage(msg: WorkerThreadChildRequest): void } | null,
  register: (
    resolve: (result: { pid: number }) => void,
    reject: (error: Error) => void,
    cleanup: () => void
  ) => void,
  onPostError: () => void
): Promise<{ pid: number }> {
  if (signal?.aborted) {
    return Promise.reject(workerProviderOwnerCancelError(Boolean(spec.storageAdmission)))
  }
  return new Promise<{ pid: number }>((resolve, reject) => {
    const onAbort = (): void => {
      try {
        getWorker()?.postMessage({ type: 'cancel-provider-owner', id })
      } catch {}
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    const cleanup = (): void => {
      signal?.removeEventListener('abort', onAbort)
    }
    register(resolve, reject, cleanup)
    try {
      const worker = getWorker()
      if (!worker) {
        throw new Error('Child process worker is unavailable')
      }
      worker.postMessage({ type: 'spawn-provider-owner', id, spec })
    } catch (error) {
      cleanup()
      onPostError()
      reject(error instanceof Error ? error : new Error(String(error)))
    }
  })
}
