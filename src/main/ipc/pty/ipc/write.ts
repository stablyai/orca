import type { PtyWindowHolderRegistry } from '../delivery/pty-window-holder'
import { getPtyIpc } from '../pty-host-bindings'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { createPtyWriteInput } from './write-input'
import { installPtyTerminalAttentionIpcHandler } from './terminal-attention'
import { observeTerminalUserInput } from '../../../telemetry/protected-milestones'
import { isActiveManagedAuthBlocked } from '../../../orca-profiles/cloud-auth/active-team-capabilities'

export function installPtyWriteIpcHandlers(deps: {
  ptyWindowHolders: PtyWindowHolderRegistry
  runtime?: OrcaRuntimeService
}): void {
  const ipcMain = getPtyIpc()
  const { runtime } = deps
  const {
    writePtyInput,
    writePtyInputAccepted,
    isPtyWritePayload,
    isPtyViewportClaimPayload,
    isHoldingWindowForPty,
    isTrustedPtyWindowEvent
  } = createPtyWriteInput(deps)

  const hostViewportClaimTails = new Map<string, Promise<boolean>>()
  // Input from every client lands here; agent sleep reads it back with who else is viewing.
  installPtyTerminalAttentionIpcHandler(deps)

  ipcMain.removeAllListeners('pty:noteUserInput')
  ipcMain.on('pty:noteUserInput', (event) => {
    if (isTrustedPtyWindowEvent(event)) {
      observeTerminalUserInput()
    }
  })

  ipcMain.on('pty:write', (event, args: unknown) => {
    if (
      isActiveManagedAuthBlocked() ||
      !isPtyWritePayload(args) ||
      !isHoldingWindowForPty(event, args.id)
    ) {
      return
    }
    const claimTail = hostViewportClaimTails.get(args.id)
    if (claimTail) {
      void claimTail.then((claimed) => (claimed ? writePtyInput(args) : false))
      return
    }
    writePtyInput(args)
  })
  ipcMain.handle('pty:writeAccepted', (event, args: unknown): boolean | Promise<boolean> => {
    if (
      isActiveManagedAuthBlocked() ||
      !isPtyWritePayload(args) ||
      !isHoldingWindowForPty(event, args.id)
    ) {
      return false
    }
    const claimTail = hostViewportClaimTails.get(args.id)
    return claimTail
      ? claimTail.then((claimed) => (claimed ? writePtyInputAccepted(args) : false))
      : writePtyInputAccepted(args)
  })
  ipcMain.removeHandler('pty:evaluateDraftHook')
  ipcMain.handle(
    'pty:evaluateDraftHook',
    async (
      event,
      args: unknown
    ): Promise<{ allowed: true; text: string; enter: boolean } | { allowed: false }> => {
      if (
        isActiveManagedAuthBlocked() ||
        !isPtyWritePayload(args) ||
        !isHoldingWindowForPty(event, args.id)
      ) {
        return { allowed: false }
      }
      const enter =
        typeof args === 'object' && args !== null && 'enter' in args && args.enter === true
      if (!runtime) {
        return { allowed: true, text: args.data, enter }
      }
      return runtime.evaluateLaunchDraftPluginHook(args.id, args.data, args.inputKind, enter)
    }
  )

  ipcMain.removeAllListeners('pty:claimViewport')
  ipcMain.on('pty:claimViewport', (event, args: unknown) => {
    if (!runtime || !isPtyViewportClaimPayload(args) || !isHoldingWindowForPty(event, args.id)) {
      return
    }
    const prior = hostViewportClaimTails.get(args.id)
    // A second mirrored pane must join the in-flight resize claim before input, never replace it with a no-op.
    const claim = (
      prior
        ? prior.then(
            () => runtime.claimRemoteDesktopHost(args.id, args.cols, args.rows),
            () => runtime.claimRemoteDesktopHost(args.id, args.cols, args.rows)
          )
        : runtime.claimRemoteDesktopHost(args.id, args.cols, args.rows)
    ).catch((error) => {
      // Claim failure drops gated input; surface it instead of failing silently.
      console.error('[pty] remote desktop host claim failed; gated input will be discarded', error)
      return false
    })
    hostViewportClaimTails.set(args.id, claim)
    void claim.then(() => {
      if (hostViewportClaimTails.get(args.id) === claim) {
        hostViewportClaimTails.delete(args.id)
      }
    })
  })
}
