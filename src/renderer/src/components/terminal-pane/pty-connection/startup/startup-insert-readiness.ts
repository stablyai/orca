import { ownRetainedString } from '../../../../../../shared/text/own-retained-string'
import {
  createLineEditorReadyOutputScanState,
  scanForLineEditorReadyOutput
} from '../../../../../../shared/terminal/output/line-editor-ready-output-scanner'
import { stripTerminalControl } from '../../../../../../shared/terminal/protocol/escape/terminal-control-stripping'

// Markerless shells: require a recognizable prompt, not just a quiet banner or trailing punctuation.
const WINDOWS_PROMPT = /^(?:PS )?[A-Za-z]:[\\/][^<>]*> *$/
const POSIX_PROMPT = /^(?:[\w.-]+@[\w.-]+(?::[~/].*| [^ ]+ )|(?:ba|z|k)?sh-[\d.]+)[$#%] +$/

export type StartupInsertReadiness = {
  ptyId: string
  generation: number
  attempted: boolean
  observe: (data: string) => boolean
}

export function createStartupInsertReadiness(
  ptyId: string,
  generation: number
): StartupInsertReadiness {
  const scanner = createLineEditorReadyOutputScanState()
  let line = ''
  return {
    ptyId,
    generation,
    attempted: false,
    observe(data: string): boolean {
      if (scanForLineEditorReadyOutput(scanner, data, 'input')) {
        return true
      }
      if (scanner.inputReady === false) {
        return false
      }
      const tail = (line + data).slice(-1024)
      line = ownRetainedString(
        tail.slice(Math.max(tail.lastIndexOf('\n'), tail.lastIndexOf('\r')) + 1)
      )
      const prompt = stripTerminalControl(line)
      return WINDOWS_PROMPT.test(prompt) || POSIX_PROMPT.test(prompt)
    }
  }
}
