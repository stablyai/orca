import type { Terminal, IDisposable } from '@xterm/xterm'
import { createOsc133CommandFinishedScanner } from '../../../../../../shared/terminal/output/terminal-osc133-command-finished'
import {
  RunningTerminalCommand,
  type TerminalCommandRun
} from '../../../../../../shared/notifications/long-running-command'

type TerminalCommandLifecycleOptions = {
  onCommandFinished: (bestEffortExitCode: number | null, run?: TerminalCommandRun) => void
  /** OSC 133;C — the shell exec'd a command; the pane's foreground changed. */
  onCommandStarted?: () => void
}

export function createTerminalCommandLifecycle(options: TerminalCommandLifecycleOptions): {
  handlePtyData: (data: string) => void
  attachXtermConsumer: (terminal: Terminal) => IDisposable
  forgetCommandStart: () => void
  dispose: () => void
} {
  let running: RunningTerminalCommand | null = null
  // Shared parsing keeps local/SSH main-side facts identical; renderer parsing still serves remote-runtime and kill-switch-off PTYs.
  const scanner = createOsc133CommandFinishedScanner(
    (exitCode) => {
      const run = running?.finish()
      running = null
      options.onCommandFinished(exitCode, run)
    },
    () => {
      running = new RunningTerminalCommand()
      options.onCommandStarted?.()
    }
  )
  const disposables: IDisposable[] = []

  return {
    handlePtyData(data) {
      scanner.scan(data)
      running?.noteOutput(data)
    },
    attachXtermConsumer(terminal) {
      // Consume OSC 133 even without side-effect authority so integration markers never paint.
      const disposable = terminal.parser.registerOscHandler(133, () => true)
      disposables.push(disposable)
      return disposable
    },
    forgetCommandStart() {
      running = null
    },
    dispose() {
      scanner.reset()
      for (const disposable of disposables.splice(0)) {
        disposable.dispose()
      }
    }
  }
}
