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
    async ({ sender }, input: unknown, requestId: unknown) => {
      if (sender.isDestroyed()) {
        throw new Error('CNB request sender closed')
      }
      const senderId = sender.id
      const cancel = (): void => cnbRequests.cancel(senderId, requestId)
      sender.once('destroyed', cancel)
      sender.once('render-process-gone', cancel)
      sender.once('did-navigate', cancel)
      try {
        return await cnbRequests.run(senderId, requestId, async (signal) => {
          const { listCnbTasks } = await import('../../source-control/cnb-tasks')
          return listCnbTasks(store, input, signal)
        })
      } finally {
        sender.removeListener('destroyed', cancel)
        sender.removeListener('render-process-gone', cancel)
        sender.removeListener('did-navigate', cancel)
      }
    }
  )
}
