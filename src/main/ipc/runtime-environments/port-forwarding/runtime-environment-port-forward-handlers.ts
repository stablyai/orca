import { BrowserWindow, ipcMain } from 'electron'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  RUNTIME_ENVIRONMENT_PORT_FORWARDS_CHANGED_CHANNEL,
  type RuntimeEnvironmentPortForwardsChanged
} from '#shared/remote-runtime/host-catalog/runtime-environment-port-forward-channel'
import {
  addPairedPortForward,
  ensurePairedPortForward,
  pairedPortForwardEnvironmentIds,
  pairedPortForwardSnapshot,
  removePairedPortForward,
  removeSavedPairedPortForward,
  updatePairedPortForward
} from '../../../ports/paired-forwards/paired-port-forwards'
import {
  endPairedForwardSession,
  endPairedForwardSessionOnAbort
} from '../../../ports/paired-forwards/paired-port-forward-session-end'
import { abortWhenRendererGone } from '../../renderer-requests/renderer-lifetime-abort'
import { takeRestoredPairedPortForwardMoves } from '../../../ports/paired-forwards/paired-port-forward-saved'
import {
  configureRuntimeEnvironmentPortForwards,
  runtimeEnvironmentSharesLoopback,
  type RuntimeEnvironmentPortForwardOptions
} from '../../../runtime/environments/port-forwarding/runtime-environment-port-forwards'

const Port = lazyZodSchema(() => z.number().int().min(1).max(65_535))
const EnvironmentId = lazyZodSchema(() => z.string().trim().min(1).max(256))
const Label = lazyZodSchema(() => z.string().max(256).optional())
const Session = lazyZodSchema(() => z.string().min(1).max(128))
const ForwardSpec = lazyZodSchema(() =>
  z.object({
    environmentId: EnvironmentId,
    localPort: Port,
    remoteHost: z.string().max(256),
    remotePort: Port,
    label: Label
  })
)

/** Forwards are made only from this renderer's gestures; paired servers and agents have no route here. */
export function registerRuntimeEnvironmentPortForwardHandlers(
  options: RuntimeEnvironmentPortForwardOptions
): void {
  configureRuntimeEnvironmentPortForwards(options, publishPortForwardsChanged)
  ipcMain.handle('runtimeEnvironments:listPortForwards', () =>
    pairedPortForwardEnvironmentIds().map(pairedPortForwardSnapshot)
  )
  ipcMain.handle('runtimeEnvironments:addPortForward', (_event, input: unknown) =>
    addPairedPortForward(ForwardSpec.parse(input))
  )
  ipcMain.handle('runtimeEnvironments:updatePortForward', (_event, input: unknown) =>
    updatePairedPortForward(ForwardSpec.extend({ id: z.string().min(1).max(64) }).parse(input))
  )
  ipcMain.handle('runtimeEnvironments:removePortForward', (_event, input: unknown) =>
    removePairedPortForward(z.object({ id: z.string().min(1).max(64) }).parse(input).id)
  )
  ipcMain.handle('runtimeEnvironments:removeSavedPortForward', (_event, input: unknown) => {
    const { environmentId, ...mapping } = ForwardSpec.omit({ label: true }).parse(input)
    return removeSavedPairedPortForward(environmentId, mapping)
  })
  ipcMain.handle('runtimeEnvironments:ensurePortForward', (event, input: unknown) => {
    const args = z
      .object({
        environmentId: EnvironmentId,
        remotePort: Port,
        label: Label,
        session: Session.optional(),
        verify: z.boolean().optional()
      })
      .parse(input)
    if (args.session) {
      // A window that reloads, crashes or closes ends its sessions, so their forwards close too.
      const lifetime = abortWhenRendererGone(event.sender)
      endPairedForwardSessionOnAbort(args.session, lifetime.signal, lifetime.dispose)
    }
    return ensurePairedPortForward(args)
  })
  ipcMain.handle('runtimeEnvironments:wslHostSharesLoopback', (_event, input: unknown) =>
    runtimeEnvironmentSharesLoopback(
      z.object({ environmentId: EnvironmentId }).parse(input).environmentId
    )
  )
  ipcMain.handle('runtimeEnvironments:endPortForwardSession', (_event, input: unknown) =>
    endPairedForwardSession(z.object({ session: Session }).parse(input).session)
  )
  ipcMain.handle('runtimeEnvironments:takeRestoredPortForwardMoves', () =>
    takeRestoredPairedPortForwardMoves()
  )
}

function publishPortForwardsChanged(change: RuntimeEnvironmentPortForwardsChanged): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) {
      continue
    }
    try {
      window.webContents.send(RUNTIME_ENVIRONMENT_PORT_FORWARDS_CHANGED_CHANNEL, change)
    } catch {
      // A renderer can disappear between isDestroyed() and send().
    }
  }
}
