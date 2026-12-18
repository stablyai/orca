import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron'
import { isActiveManagedAuthBlocked } from '../../../orca-profiles/cloud-auth/active-team-capabilities'
import type { PtyWindowHolderRegistry } from '../delivery/pty-window-holder'
import { getPtyIpc } from '../pty-host-bindings'
import type { PtyIpcSession } from '../session'
import type { PtyViewportClaimPayload, PtyWritePayload } from './write-input'

export function admitRendererInput(
  holders: PtyWindowHolderRegistry,
  event: IpcMainEvent | IpcMainInvokeEvent,
  value: unknown
): value is PtyWritePayload {
  return (
    !isActiveManagedAuthBlocked() &&
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    'data' in value &&
    typeof value.data === 'string' &&
    (!('requireStartupDialog' in value) ||
      value.requireStartupDialog === undefined ||
      typeof value.requireStartupDialog === 'string') &&
    holders.isHoldingWindowEvent(event, value.id)
  )
}

const isPtyViewportClaimPayload = (value: unknown): value is PtyViewportClaimPayload =>
  typeof value === 'object' &&
  value !== null &&
  'id' in value &&
  typeof value.id === 'string' &&
  value.id.length > 0 &&
  'cols' in value &&
  typeof value.cols === 'number' &&
  Number.isFinite(value.cols) &&
  value.cols > 0 &&
  'rows' in value &&
  typeof value.rows === 'number' &&
  Number.isFinite(value.rows) &&
  value.rows > 0

export function installPtyRendererInput(
  {
    runtime,
    ptyWindowHolders,
    inputQueue
  }: Pick<PtyIpcSession, 'runtime' | 'ptyWindowHolders' | 'inputQueue'>,
  getSession: () => PtyIpcSession
): void {
  const ipcMain = getPtyIpc()
  const submit = (
    event: IpcMainEvent | IpcMainInvokeEvent,
    args: unknown,
    acknowledged: boolean
  ): boolean | Promise<boolean> => {
    // A later move changes admission for future messages only.
    if (!admitRendererInput(ptyWindowHolders, event, args)) {
      return false
    }
    return inputQueue.run(
      args.id,
      () => {
        const session = getSession()
        return acknowledged ? session.writePtyInputAccepted(args) : session.writePtyInput(args)
      },
      () => false,
      inputQueue.viewportClaim(args.id)
    )
  }
  ipcMain.on('pty:write', (event, args: unknown) => {
    void submit(event, args, false)
  })
  ipcMain.handle('pty:writeAccepted', (event, args: unknown) => submit(event, args, true))

  ipcMain.removeAllListeners('pty:claimViewport')
  ipcMain.on('pty:claimViewport', (event, args: unknown) => {
    if (
      !runtime ||
      !isPtyViewportClaimPayload(args) ||
      !ptyWindowHolders.isHoldingWindowEvent(event, args.id)
    ) {
      return
    }
    inputQueue.claimViewport(args.id, () =>
      runtime.claimRemoteDesktopHost(args.id, args.cols, args.rows)
    )
  })
}
