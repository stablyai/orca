import { waitForTerminalOutputParsed } from '@/lib/pane-manager/terminal-output/pane-terminal-output-scheduler'
import { registerPendingInsertCancellation } from '../../input/paste/terminal-pane-paste-dispatch'
import { executeTerminalStartupCommandPaste } from '../../input/paste/terminal-startup-command-paste'
import { resolveTerminalPasteRuntime } from '../../input/paste/terminal-paste-runtime'
import { CLIENT_PLATFORM } from '@/lib/workspace/creation/new-workspace'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PendingStartupCommand } from './fresh-spawn-types'
import { createStartupInsertReadiness } from './startup-insert-readiness'

export function bindPendingStartupCommandDelivery(session: ConnectPanePtySession): void {
  const isStartupPasteTargetCurrent = (ptyId: string | null): boolean =>
    !session.disposed &&
    session.deps.paneTransportsRef.current.get(session.pane.id) === session.transport &&
    session.transport.getPtyId() === ptyId
  const pending: PendingStartupCommand | null = session.pendingStartupCommand
  if (pending?.appendEnter === false) {
    registerPendingInsertCancellation(session.transport, (ptyId) => {
      if (session.pendingStartupCommand === pending && isStartupPasteTargetCurrent(ptyId)) {
        session.pendingStartupCommand = null
      }
    })
  }
  const runTerminalPasteStartupCommand = async (
    { command, appendEnter }: PendingStartupCommand,
    current: () => boolean
  ): Promise<boolean> => {
    const ptyId = session.transport.getPtyId()
    const result = await executeTerminalStartupCommandPaste({
      command,
      pane: session.pane,
      ptyId,
      runtime: resolveTerminalPasteRuntime({
        platform: CLIENT_PLATFORM,
        ptyId,
        transport: session.transport,
        isWindowsConpty: session.isNativeWindowsConpty
      }),
      transport: session.transport,
      isTargetCurrent: (target) => current() && isStartupPasteTargetCurrent(target)
    })
    if (result.status !== 'pasted' || !current() || !isStartupPasteTargetCurrent(ptyId)) {
      return false
    }
    // Append Enter off leaves the pasted text editable at the prompt instead of submitting it.
    if (appendEnter === false) {
      return true
    }
    return session.transport.sendInput('\r', 'launch')
  }
  let deliveryRevision = 0
  session.schedulePendingStartupCommandDelivery = (data = ''): void => {
    const startup: PendingStartupCommand | null = session.pendingStartupCommand
    if (!startup || startup.resumeSource?.cancelled || startup.insertReadiness?.attempted) {
      return
    }
    if (startup.appendEnter === false && !data) {
      return
    }
    if (session.startupInjectTimer !== null) {
      clearTimeout(session.startupInjectTimer)
      session.startupInjectTimer = null
    }
    const revision = ++deliveryRevision
    const generation = session.transportStreamGeneration
    if (startup.appendEnter === false && session.shouldDeliverStartupViaTerminalPaste) {
      const ptyId = session.transport.getPtyId()
      if (!ptyId || !isStartupPasteTargetCurrent(ptyId)) {
        return
      }
      if (startup.insertReadiness && startup.insertReadiness.ptyId !== ptyId) {
        session.pendingStartupCommand = null
        return
      }
      if (!startup.insertReadiness || startup.insertReadiness.generation !== generation) {
        startup.insertReadiness = createStartupInsertReadiness(ptyId, generation)
      }
      if (!startup.insertReadiness.observe(data)) {
        return
      }
    }
    const isCurrent = (): boolean =>
      !session.disposed &&
      session.pendingStartupCommand === startup &&
      !startup.resumeSource?.cancelled &&
      generation === session.transportStreamGeneration &&
      (!startup.insertReadiness || isStartupPasteTargetCurrent(startup.insertReadiness.ptyId)) &&
      (startup.isCurrent?.() ?? true)
    session.startupInjectTimer = setTimeout(() => {
      session.startupInjectTimer = null
      void (async () => {
        if (!isCurrent()) {
          return
        }
        if (session.shouldDeliverStartupViaTerminalPaste) {
          await waitForTerminalOutputParsed(session.pane.terminal)
        }
        if (!isCurrent() || (startup.insertReadiness && revision !== deliveryRevision)) {
          return
        }
        if (startup.insertReadiness) {
          startup.insertReadiness.attempted = true
        }
        const command = startup.command
        const submitted = session.shouldDeliverStartupViaTerminalPaste
          ? await runTerminalPasteStartupCommand(startup, isCurrent)
          : session.transport.sendInput(`${command}\r`, 'launch')
        if (submitted) {
          session.armStartupDraftReadinessObservation()
        } else {
          session.releaseUnattemptedStartupDraftPasteDelivery()
        }
        if (session.pendingStartupCommand === startup) {
          session.pendingStartupCommand = null
        }
      })()
    }, 50)
  }
}
