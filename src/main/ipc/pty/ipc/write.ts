import { isDesktopCoreOwnerBackend } from '#shared/backend/desktop-core-owner-switch'
import {
  isNumberedInput,
  type InputAck,
  type InputReply
} from '#shared/terminal/input/numbered-input'
import type { PtyWindowHolderRegistry } from '../delivery/pty-window-holder'
import { getPtyIpc, type PtyWebContents } from '../../../runtime/terminal/pty/pty-host-bindings'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { TerminalInputPausedError } from '../../../runtime/terminal/input/terminal-input-admission'
import { createPtyWriteInput, numberedInputShell } from '../delivery/write-input'
import { ptyOwnership } from '../../../providers/pty/ownership-state'
import { installPtyTerminalAttentionIpcHandler } from './terminal-attention'
import { observeTerminalUserInput } from '../../../telemetry/protected-milestones'
import { isActiveManagedAuthBlocked } from '../../../orca-profiles/cloud-auth/active-team-capabilities'

function inputReply(sender: PtyWebContents, id: string): InputReply {
  return (ack) => {
    try {
      if (!sender.isDestroyed()) {
        sender.send('pty:inputSettled', { id, ...ack })
      }
    } catch {
      // The document retries unconfirmed input on its next port.
    }
  }
}

export function installPtyWriteIpcHandlers(deps: {
  ptyWindowHolders: PtyWindowHolderRegistry
  pendingHeldInputWriteByPty?: Map<string, Promise<void>>
  runtime?: OrcaRuntimeService
}): void {
  const ipcMain = getPtyIpc()
  const { runtime, pendingHeldInputWriteByPty } = deps
  const {
    writeNumbered,
    writePtyInput,
    writePtyInputSettled,
    writePtyInputAccepted,
    isPtyWritePayload,
    isPtyViewportClaimPayload,
    isHoldingWindowForPty,
    isTrustedPtyWindowEvent
  } = createPtyWriteInput(deps)

  const hostViewportClaimTails = new Map<string, Promise<boolean>>()
  const runAfterHeldInput = <T>(ptyId: string, run: () => T | Promise<T>): T | Promise<T> => {
    const heldTail = pendingHeldInputWriteByPty?.get(ptyId)
    if (!heldTail || !pendingHeldInputWriteByPty) {
      return run()
    }
    const next = heldTail.then(run, run)
    const settled = next.then(
      () => {},
      () => {}
    )
    pendingHeldInputWriteByPty.set(ptyId, settled)
    void settled.finally(() => {
      if (pendingHeldInputWriteByPty.get(ptyId) === settled) {
        pendingHeldInputWriteByPty.delete(ptyId)
      }
    })
    return next
  }
  // Input from every client lands here; agent sleep reads it back with who else is viewing.
  installPtyTerminalAttentionIpcHandler(deps)

  ipcMain.removeAllListeners('pty:noteUserInput')
  ipcMain.on('pty:noteUserInput', (event) => {
    if (isTrustedPtyWindowEvent(event)) {
      observeTerminalUserInput()
    }
  })

  ipcMain.on('pty:write', (event, args: unknown) => {
    if (!isPtyWritePayload(args)) {
      return
    }
    const { id, seq } = args
    if (args.stream !== undefined || args.shell !== undefined || args.resumed !== undefined) {
      if (!isDesktopCoreOwnerBackend() || !isNumberedInput(args)) {
        return
      }
      const reply = inputReply(event.sender, id)
      const { stream, shell } = args
      const refuse = (reason: InputAck['reason']): void =>
        reply({ stream, shell, applied: 0, reason })
      const allowed = (): boolean =>
        !isActiveManagedAuthBlocked() && isHoldingWindowForPty(event, id)
      if (!allowed()) {
        // A restarted backend proves which window holds a terminal only when it adopts it.
        return refuse(ptyOwnership.has(id) ? 'refused' : 'not-ready')
      }
      const send = (claimed = true): void => {
        if (!claimed || !allowed()) {
          return refuse('refused')
        }
        const reason = writeNumbered(args, reply)
        if (reason) {
          refuse(reason)
        }
      }
      try {
        const pending = runAfterHeldInput(id, () => {
          const claim = hostViewportClaimTails.get(id)
          return claim ? claim.then(send) : send()
        })
        void pending?.catch(() => refuse('not-ready'))
      } catch {
        refuse('not-ready')
      }
      return
    }
    const numbered = typeof seq === 'number' && Number.isSafeInteger(seq) && seq > 0
    const write = numbered ? writePtyInputSettled : writePtyInput
    const run = (): boolean | Promise<boolean> => {
      if (isActiveManagedAuthBlocked() || !isHoldingWindowForPty(event, id)) {
        return false
      }
      return runAfterHeldInput(id, () => {
        const claimTail = hostViewportClaimTails.get(id)
        return claimTail ? claimTail.then((claimed) => claimed && write(args)) : write(args)
      })
    }
    if (!numbered) {
      void run()
      return
    }
    const reply = (ok: boolean, error?: unknown): void => {
      try {
        if (!event.sender.isDestroyed()) {
          const paused = error instanceof TerminalInputPausedError
          const shell = ok ? numberedInputShell(id) : undefined
          event.sender.send('pty:inputSettled', {
            id,
            seq,
            ok,
            ...(paused ? { paused } : {}),
            ...(shell ? { shell } : {})
          })
        }
      } catch {
        // A retired document accounts for its unanswered writes on port loss.
      }
    }
    try {
      const result = run()
      if (typeof result === 'boolean') {
        reply(result)
      } else {
        void result.then(reply, (error) => reply(false, error))
      }
    } catch (error) {
      reply(false, error)
    }
  })
  ipcMain.handle(
    'pty:writeAccepted',
    (
      event,
      args: unknown
    ): boolean | { ok: false; paused: true } | Promise<boolean | { ok: false; paused: true }> => {
      if (
        isActiveManagedAuthBlocked() ||
        !isPtyWritePayload(args) ||
        !isHoldingWindowForPty(event, args.id)
      ) {
        return false
      }
      const pausedReply = (error: unknown): { ok: false; paused: true } => {
        if (error instanceof TerminalInputPausedError) {
          return { ok: false, paused: true }
        }
        throw error
      }
      try {
        const result = runAfterHeldInput(args.id, () => {
          const claimTail = hostViewportClaimTails.get(args.id)
          return claimTail
            ? claimTail.then((claimed) => (claimed ? writePtyInputAccepted(args) : false))
            : writePtyInputAccepted(args)
        })
        return typeof result === 'boolean' ? result : result.catch(pausedReply)
      } catch (error) {
        return pausedReply(error)
      }
    }
  )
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
      return runtime.parts.input.evaluateLaunchDraftPluginHook(
        args.id,
        args.data,
        args.inputKind,
        enter
      )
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
            () => runtime.parts.views.claimRemoteDesktopHost(args.id, args.cols, args.rows),
            () => runtime.parts.views.claimRemoteDesktopHost(args.id, args.cols, args.rows)
          )
        : runtime.parts.views.claimRemoteDesktopHost(args.id, args.cols, args.rows)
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
