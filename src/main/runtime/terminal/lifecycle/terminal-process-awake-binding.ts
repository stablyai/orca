import { isRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { clientOnlyUnverifiableInspection } from '#shared/terminal/pty/lifecycle/terminal-process-inspection'
import { TerminalProcessAwakeMonitor } from '../../../power/terminal-process-awake-monitor'
import { inspectPtyProviderProcess } from '../../../providers/pty/process-inspection'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'

type TerminalProcessAwakeBinding = {
  setEnabled: (enabled: boolean) => void
  dispose: () => void
}

export type TerminalProcessAwakeRuntime = {
  parts: {
    records: {
      ptysById: ReadonlyMap<
        string,
        Pick<
          RuntimePtyWorktreeRecord,
          'ptyId' | 'connected' | 'connectionId' | 'isWsl' | 'wslDistro'
        >
      >
      watchPtyChanges: (listener: (ptyId: string | null) => void) => () => void
    }
    ptyHost: {
      isPtyKnownExited: (ptyId: string) => boolean
    }
    host: {
      getLocalProvider: () => IPtyProvider | null
    }
    output: {
      subscribeCommandActivity: (listener: (ptyId: string) => void) => () => void
    }
  }
}

/** Connects local registered runtime terminals to TerminalProcessAwakeMonitor with zero work while disabled. */
export function bindTerminalProcessAwakeToRuntime(
  runtime: TerminalProcessAwakeRuntime,
  onActiveCountChanged: (activeCount: number) => void
): TerminalProcessAwakeBinding {
  const isLocalLivePty = (
    pty: Pick<
      RuntimePtyWorktreeRecord,
      'ptyId' | 'connected' | 'connectionId' | 'isWsl' | 'wslDistro'
    >
  ): boolean =>
    pty.connected &&
    pty.connectionId === null &&
    pty.isWsl !== true &&
    !pty.wslDistro?.trim() &&
    !isRemoteRuntimePtyId(pty.ptyId) &&
    !runtime.parts.ptyHost.isPtyKnownExited(pty.ptyId)

  const listLocalPtyIds = (): string[] => {
    const ids: string[] = []
    for (const pty of runtime.parts.records.ptysById.values()) {
      if (isLocalLivePty(pty)) {
        ids.push(pty.ptyId)
      }
    }
    return ids
  }

  const monitor = new TerminalProcessAwakeMonitor({
    listLocalPtyIds,
    inspectPty: async (ptyId, signal) => {
      const provider = runtime.parts.host.getLocalProvider()
      if (!provider) {
        return clientOnlyUnverifiableInspection('transport_loss')
      }
      return inspectPtyProviderProcess(provider, ptyId, {
        steadyState: true,
        scanChildProcesses: true,
        ignoreIdleNestedShells: true,
        signal
      })
    },
    onActiveCountChanged
  })

  const unsubscribePtyChanges = runtime.parts.records.watchPtyChanges((ptyId) => {
    if (ptyId === null) {
      monitor.noteTerminalsChanged()
      return
    }
    const pty = runtime.parts.records.ptysById.get(ptyId)
    if (!pty || !isLocalLivePty(pty)) {
      monitor.noteTerminalExited(ptyId)
      return
    }
    monitor.noteTerminalsChanged()
  })

  const unsubscribeCommandActivity = runtime.parts.output.subscribeCommandActivity((ptyId) => {
    const pty = runtime.parts.records.ptysById.get(ptyId)
    if (pty && isLocalLivePty(pty)) {
      monitor.noteTerminalActivity(ptyId)
    }
  })

  return {
    setEnabled: (enabled) => monitor.setEnabled(enabled),
    dispose: () => {
      unsubscribePtyChanges()
      unsubscribeCommandActivity()
      monitor.dispose()
    }
  }
}
