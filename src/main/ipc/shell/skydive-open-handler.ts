import { runProcess } from '@orca/process-host'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { isFullTrustWindowSender } from '../../window/app-window-registry'

export function registerSkydiveOpenHandler(
  ipc: IpcHandleRegistrar,
  isEnabled: () => boolean
): void {
  ipc.handle('shell:openSkydive', async (event): Promise<boolean> => {
    if (
      process.platform !== 'darwin' ||
      !isFullTrustWindowSender(event.sender) ||
      event.senderFrame !== event.sender.mainFrame ||
      !isEnabled()
    ) {
      return false
    }
    try {
      const result = await runProcess({
        program: '/usr/bin/open',
        args: ['-b', 'com.openai.sky.dive'],
        cwd: '/',
        env: {},
        timeoutMs: 5000
      })
      return result.code === 0 && !result.timedOut
    } catch {
      return false
    }
  })
}
