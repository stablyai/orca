import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import {
  clearReadAloudServer,
  getReadAloudServerStatus,
  saveVerifiedReadAloudServer
} from '../speech/read-aloud/read-aloud-server-store'
import type { ReadAloudServerInput } from '../../shared/speech/read-aloud/read-aloud-params'

/** Settings > Voice > Read aloud: the voice server paired phones read replies aloud with. */
export function registerReadAloudServerHandlers(ipc: IpcHandleRegistrar): void {
  ipc.handle('speech:getReadAloudServer', () => getReadAloudServerStatus())
  ipc.handle('speech:saveReadAloudServer', (_event, input: ReadAloudServerInput) =>
    saveVerifiedReadAloudServer(input)
  )
  ipc.handle('speech:clearReadAloudServer', () => clearReadAloudServer())
}
