import type { IDisposable, IParser } from '@xterm/xterm'
import {
  MODE_2031,
  mode2031StatusReport
} from '../../../../../shared/terminal/protocol/queries/terminal-color-scheme-protocol'
import { guardParserHandler } from './terminal-parser-handler-guard'

type Mode2031StatusQueryDeps = {
  parser: Pick<IParser, 'registerCsiHandler' | 'registerEscHandler'>
  sendInput: (data: string) => boolean | void
  isReplaying: () => boolean
  /** The pane's mode-2031 subscription when the handlers install; later bytes and setMode2031Subscribed move it. */
  subscribed: boolean
}

export type Mode2031StatusQueryReplies = IDisposable & {
  /** Subscription facts for bytes this xterm never parses (hidden-delivery gate, PTY replacement). */
  setMode2031Subscribed: (subscribed: boolean) => void
}

/** xterm reports 2031 as unrecognized even though panes implement it; answer DECRQM for it. */
export function installMode2031StatusQueryReplies(
  deps: Mode2031StatusQueryDeps
): Mode2031StatusQueryReplies {
  // DECRQM answers in parse order: the pane's subscription map updates when a raw chunk arrives, before earlier queries in it parse.
  let subscribed = deps.subscribed
  const trackMode2031 = (set: boolean) =>
    guardParserHandler('csi-mode-2031-track', (params: (number | number[])[]) => {
      if (params.includes(MODE_2031)) {
        subscribed = set
      }
      // Fall through so xterm still applies every other mode in the sequence.
      return false
    })
  // xterm's RIS and DECSTR clear 2031 in the headless model; match so pane and model answer alike.
  const resetMode2031 = guardParserHandler('mode-2031-reset', () => {
    subscribed = false
    return false
  })
  const disposables = [
    deps.parser.registerCsiHandler({ prefix: '?', final: 'h' }, trackMode2031(true)),
    deps.parser.registerCsiHandler({ prefix: '?', final: 'l' }, trackMode2031(false)),
    deps.parser.registerEscHandler({ final: 'c' }, resetMode2031),
    deps.parser.registerCsiHandler({ intermediates: '!', final: 'p' }, resetMode2031),
    deps.parser.registerCsiHandler(
      { prefix: '?', intermediates: '$', final: 'p' },
      guardParserHandler('csi-mode-2031-status-query', (params) => {
        if (params[0] !== MODE_2031) {
          return false
        }
        if (!deps.isReplaying()) {
          deps.sendInput(mode2031StatusReport(subscribed))
        }
        return true
      })
    )
  ]
  return {
    dispose: () => {
      for (const disposable of disposables) {
        disposable.dispose()
      }
    },
    setMode2031Subscribed: (value) => {
      subscribed = value
    }
  }
}
