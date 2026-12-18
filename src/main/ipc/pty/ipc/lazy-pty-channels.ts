import { resolvePtyExecutionHost } from '../provider/registry'
import { captureReplacementAuthority } from './pane-authority'
import { captureKillAuthority } from './kill-authority'
import { getDaemonProvider } from '../../../daemon/providers/lifecycle/daemon-provider-state'
import type { installIdlePtyWindows } from '../delivery/idle-pty-windows'
import {
  getPtyRendererDeliveryDebugSnapshot,
  resetPtyRendererDeliveryDebug
} from '../delivery/debug'
import type { InstallPtyIpcArgs, installPtyBootstrap } from '../pty-bootstrap'
import {
  getPtyIpc,
  getPtyHostBindings,
  setPtyHostBindings,
  type PtyIpcSurface
} from '../pty-host-bindings'
import { PTY_IPC_HANDLE_CHANNELS, PTY_IPC_ON_CHANNELS } from './clear-pty-ipc-channels'

type Handle = Parameters<PtyIpcSurface['handle']>[1]
type On = Parameters<PtyIpcSurface['on']>[1]

export function createLazyPtyChannels(
  windows: ReturnType<typeof installIdlePtyWindows>,
  { runtime, store }: InstallPtyIpcArgs,
  startup: ReturnType<typeof installPtyBootstrap>,
  load: () => Promise<unknown>,
  isLoading: () => boolean,
  reportError: (error: unknown) => void
) {
  const ipc = getPtyIpc()
  const handles = new Map<string, Handle>()
  const listeners = new Map<string, On>()
  let published = false
  const registrar: PtyIpcSurface = {
    handle(channel, fn) {
      if (handles.has(channel)) {
        throw new Error(`Duplicate PTY handler: ${channel}`)
      }
      handles.set(channel, fn)
    },
    on(channel, fn) {
      if (listeners.has(channel)) {
        throw new Error(`Duplicate PTY listener: ${channel}`)
      }
      listeners.set(channel, fn)
    },
    removeHandler: (channel) => handles.delete(channel),
    removeAllListeners: (channel) => listeners.delete(channel)
  }

  for (const channel of PTY_IPC_HANDLE_CHANNELS) {
    ipc.handle(channel, (event, ...args) => {
      if (published) {
        return handles.get(channel)!(event, ...args)
      }
      if (channel === 'pty:spawn' && args[0]?.replacesPtyId !== undefined) {
        return (async () => {
          const replacement = captureReplacementAuthority(
            { ...startup, runtime, store, ptyWindowHolders: windows.holders },
            event,
            args[0],
            windows.inputQueue
          )
          try {
            await load()
            replacement?.validate()
            return await handles.get(channel)!(event, ...args)
          } finally {
            replacement?.release()
          }
        })()
      }
      if (channel === 'pty:kill' || channel === 'pty:killFenced') {
        const fenced = channel === 'pty:killFenced'
        const authority = captureKillAuthority(
          { ...startup, ptyWindowHolders: windows.holders },
          windows.inputQueue,
          event,
          args[0]?.id,
          channel
        )
        if (typeof authority === 'string') {
          return fenced ? { outcome: 'refused', reason: authority } : undefined
        }
        const ready = load()
        return (authority.handoff ? Promise.all([ready, authority.handoff]) : ready)
          .then(() => {
            if (!authority.valid()) {
              if (authority.restored && !fenced) {
                throw new Error('terminal_pane_owner_changed')
              }
              return fenced ? { outcome: 'refused', reason: 'unverifiable' } : undefined
            }
            return handles.get(channel)!(event, ...args)
          })
          .finally(authority.release)
      }
      // Before the first session no renderer has delivery debt, pending data or a local screen.
      if (channel === 'pty:reportRendererDeliveryState') {
        return { inFlightTotalChars: 0, inFlightPtyCount: 0, msSinceLastAck: null }
      }
      if (!isLoading()) {
        if (channel === 'pty:getRendererDeliveryDebugSnapshot') {
          return getPtyRendererDeliveryDebugSnapshot()
        }
        if (channel === 'pty:resetRendererDeliveryDebug') {
          return resetPtyRendererDeliveryDebug()
        }
        if (channel === 'pty:sideEffectSnapshot') {
          return typeof args[0]?.id === 'string' && args[0].id
            ? (runtime?.getTerminalSideEffectSnapshot(args[0].id) ?? null)
            : null
        }
        if (
          channel === 'pty:getMainBufferSnapshot' &&
          (!runtime ||
            typeof args[0]?.id !== 'string' ||
            !args[0].id ||
            (!getDaemonProvider() && !runtime.ptyRecordOf(args[0].id)))
        ) {
          return null
        }
        if (channel === 'pty:getTerminalAttention' && !args[0]?.length) {
          return {}
        }
      }
      return load().then(() => handles.get(channel)!(event, ...args))
    })
  }
  for (const channel of PTY_IPC_ON_CHANNELS) {
    ipc.on(channel, (event, ...args) => {
      if (published) {
        listeners.get(channel)!(event, ...args)
        return
      }
      if (channel === 'pty:rendererDispatcherReady') {
        windows.markReady(event.sender)
        return
      }
      const slot = windows.holders.resolveSlotForSender(event.sender)
      const id = args[0]?.id
      if (!slot || (typeof id === 'string' && !windows.holders.isHoldingWindowEvent(event, id))) {
        return
      }
      const generation = slot.documentGeneration
      const deliver = () => {
        if (slot.documentGeneration === generation) {
          listeners.get(channel)!(event, ...args)
        }
      }
      if (
        typeof id === 'string' &&
        (channel === 'pty:signal' ||
          channel === 'pty:clearBuffer' ||
          channel === 'pty:resetInputModes')
      ) {
        const handoff = startup.getLocalPtyProviderStartupPromise(resolvePtyExecutionHost(id))
        const { current, release } = windows.inputQueue.watchControl(id, handoff)
        void Promise.all([load(), handoff])
          .then(() => {
            if (current()) {
              deliver()
            }
          })
          .finally(release)
          .catch(reportError)
        return
      }
      // Register reactions in receive order without waiting for a spawn's serializer or cancellation.
      void load().then(deliver).catch(reportError)
    })
  }

  return {
    // Capture the synchronous installation without replacing Electron's live listeners.
    register<T>(install: () => T): T {
      const bindings = getPtyHostBindings()
      setPtyHostBindings({ ...bindings, ipc: registrar })
      try {
        return install()
      } finally {
        setPtyHostBindings(bindings)
      }
    },
    publish() {
      if (
        handles.size !== PTY_IPC_HANDLE_CHANNELS.length ||
        listeners.size !== PTY_IPC_ON_CHANNELS.length ||
        PTY_IPC_HANDLE_CHANNELS.some((channel) => !handles.has(channel)) ||
        PTY_IPC_ON_CHANNELS.some((channel) => !listeners.has(channel))
      ) {
        throw new Error('PTY IPC channels are out of date')
      }
      published = true
    }
  }
}
