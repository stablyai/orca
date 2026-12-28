import type { Terminal } from '@xterm/xterm'

type QueryParams = { params: number[] }

/** xterm's own answers, called without its parser, which can be inside an escape sequence that newer output will finish. */
type XtermQueryHandlers = {
  deviceStatus: (params: QueryParams) => boolean
  deviceStatusPrivate: (params: QueryParams) => boolean
  sendDeviceAttributesSecondary: (params: QueryParams) => boolean
  sendXtVersion: (params: QueryParams) => boolean
  requestMode: (params: QueryParams, ansi: boolean) => boolean
  requestStatusString: (data: string, params: QueryParams) => boolean
  kittyKeyboardQuery: (params: QueryParams) => boolean
}

// oxlint-disable-next-line no-control-regex -- queries start with ESC by definition
const CSI_QUERY = /^\x1b\[([?>=]?)(\d*)[\d;]*(\$?[cnpqu])$/
// oxlint-disable-next-line no-control-regex -- the request sits between DCS and ST
const DCS_STATUS_REQUEST = /^\x1bP\$q([^\x1b\x9c]*)(?:\x1b\\|\x9c)$/

function callXterm(handlers: XtermQueryHandlers, query: string): void {
  const status = DCS_STATUS_REQUEST.exec(query)
  if (status) {
    handlers.requestStatusString(status[1]!, { params: [0] })
    return
  }
  const csi = CSI_QUERY.exec(query)
  if (!csi) {
    return
  }
  const params = { params: [Number(csi[2])] }
  switch (`${csi[1]}${csi[3]}`) {
    case 'n':
      handlers.deviceStatus(params)
      break
    case '?n':
      handlers.deviceStatusPrivate(params)
      break
    case '>c':
      handlers.sendDeviceAttributesSecondary(params)
      break
    case '>q':
      handlers.sendXtVersion(params)
      break
    case '$p':
      handlers.requestMode(params, true)
      break
    case '?$p':
      handlers.requestMode(params, false)
      break
    case '?u':
      handlers.kittyKeyboardQuery(params)
      break
  }
}

/** Sends what xterm answers to a query whose output was dropped unparsed. */
export function replyDroppedXtermQuery(
  terminal: Pick<Terminal, 'onData'>,
  query: string,
  sendInput: (data: string) => boolean | void,
  isReplaying: boolean
): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: private xterm surface; checked below because an upgrade can move it.
  const { _core: core } = terminal as { _core?: { _inputHandler?: XtermQueryHandlers } }
  if (!core?._inputHandler) {
    return
  }
  // The pane forwards xterm's answers itself, except during a replay, where it takes them for the replay's own.
  const direct = isReplaying ? terminal.onData((data) => void sendInput(data)) : null
  try {
    callXterm(core._inputHandler, query)
  } finally {
    direct?.dispose()
  }
}
