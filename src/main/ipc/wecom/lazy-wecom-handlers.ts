import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'
import { isTrustedMainRendererSender } from '../renderer-requests/main-renderer-sender-trust'
import type { WecomApi } from '../../../shared/wecom/wecom-smartsheet'

let trustedRendererId: number | null = null

export function setTrustedWecomRendererWebContentsId(id: number | null): void {
  trustedRendererId = id
}

export function registerLazyWecomHandlers(): void {
  registerLazyIpcHandleGroup(['wecom:listTasks', 'wecom:status'], async (ipc) => {
    const { listWecomTasks, wecomStatus } = await import('../../wecom/wecom-task-reader')
    ipc.handle('wecom:status', (event) => {
      if (!isTrustedMainRendererSender(event.sender, trustedRendererId)) {
        throw new Error('Unauthorized WeCom IPC sender.')
      }
      return wecomStatus()
    })
    ipc.handle('wecom:listTasks', (event, args: Parameters<WecomApi['listTasks']>[0]) => {
      if (!isTrustedMainRendererSender(event.sender, trustedRendererId)) {
        throw new Error('Unauthorized WeCom IPC sender.')
      }
      return listWecomTasks(args)
    })
  })
}
