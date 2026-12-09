import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { serializeBudgetedMobileSnapshot } from '../../runtime/rpc/methods/terminal/terminal-snapshot-publication'
import type { PluginTerminalOutputSource } from '../workers/host-api/plugin-terminal-streams'

type TerminalOutputRuntime = Pick<
  OrcaRuntimeService,
  | 'getTerminalPtyIdForHandle'
  | 'serializeTerminalBuffer'
  | 'getTerminalSize'
  | 'holdHeadlessTerminalThroughExit'
  | 'registerRawTerminalViewSubscriber'
  | 'subscribeToTerminalData'
  | 'subscribeToTerminalResize'
  | 'subscribeToPtyExit'
>

/** Main's runtime as plugins' terminal source: the screen a phone gets, and live output. */
export function pluginTerminalOutputSource(
  runtime: TerminalOutputRuntime
): PluginTerminalOutputSource {
  return {
    ptyFor: (terminalId) => runtime.getTerminalPtyIdForHandle(terminalId),
    async screen(ptyId) {
      const snapshot = await serializeBudgetedMobileSnapshot(runtime, ptyId)
      if (!snapshot) {
        return null
      }
      return {
        // The unfinished escape goes last, so the next output completes it.
        ansi: snapshot.data + (snapshot.pendingEscapeTailAnsi ?? ''),
        cols: snapshot.cols,
        rows: snapshot.rows,
        ...(snapshot.seq === undefined ? {} : { seq: snapshot.seq })
      }
    },
    size: (ptyId) => runtime.getTerminalSize(ptyId),
    watch(ptyId, listener) {
      const stops = [
        // Raw presence keeps a hidden pane's output from being thinned; it neither sizes the PTY
        // nor answers its queries.
        runtime.registerRawTerminalViewSubscriber(ptyId),
        // An exit disposes the PTY's model; keep it so a resync can still send the final screen.
        runtime.holdHeadlessTerminalThroughExit(ptyId),
        runtime.subscribeToTerminalData(ptyId, (data, meta) => listener.data(data, meta)),
        runtime.subscribeToTerminalResize(ptyId, ({ cols, rows }) =>
          listener.resize({ cols, rows })
        ),
        runtime.subscribeToPtyExit(ptyId, () => listener.exit())
      ]
      return () => {
        for (const stop of stops) {
          stop()
        }
      }
    }
  }
}
