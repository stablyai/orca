import type { IpcMainInvokeEvent } from 'electron'
import { CnbTaskRequests } from '../../source-control/cnb-task-requests'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { Store } from '../../persistence/loading-store/store'

export function registerCnbTaskHandlers(store: Store, ipc: IpcHandleRegistrar): void {
  const cnbRequests = new CnbTaskRequests()
  ipc.handle('hostedReview:cancelCnbTasks', ({ sender }, requestId: unknown) => {
    cnbRequests.cancel(sender.id, requestId)
  })
  ipc.handle(
    'hostedReview:listCnbTasks',
    async (
      { sender, invokeSignal }: IpcMainInvokeEvent & { invokeSignal?: AbortSignal },
      input: unknown,
      requestId: unknown
    ) => {
      invokeSignal?.throwIfAborted()
      if (sender.isDestroyed()) {
        throw new Error('CNB request sender closed')
      }
      const senderId = sender.id
      const cancel = (): void => cnbRequests.cancel(senderId, requestId)
      invokeSignal?.addEventListener('abort', cancel, { once: true })
      sender.once('destroyed', cancel)
      sender.once('render-process-gone', cancel)
      sender.once('did-navigate', cancel)
      try {
        return await cnbRequests.run(senderId, requestId, async (signal) => {
          const { listCnbTasks } = await import('../../source-control/cnb-tasks')
          signal.throwIfAborted()
          return listCnbTasks(store, input, signal)
        })
      } finally {
        invokeSignal?.removeEventListener('abort', cancel)
        sender.removeListener('destroyed', cancel)
        sender.removeListener('render-process-gone', cancel)
        sender.removeListener('did-navigate', cancel)
      }
    }
  )
}
