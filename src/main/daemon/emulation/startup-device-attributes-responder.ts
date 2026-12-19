/** The daemon owns DA1 during startup and cursor reports during the first pwsh command. */
import type { Terminal } from '@xterm/headless'
import { PRIMARY_DEVICE_ATTRIBUTES_QUERY_SEQUENCES } from '../../../shared/terminal/protocol/queries/terminal-reply-query-extraction'

type DeviceAttributesParser = Pick<Terminal['parser'], 'registerCsiHandler'>

/** Match renderer attributes so startup gating does not change TUI capabilities. */
export const STARTUP_DA1_RESPONSE = '\x1b[?1;2c'

// xterm accepts both CSI encodings, including zero-padded parameters.
function cursorQueryLength(sequence: string): number {
  let at = sequence.startsWith('\x1b[') ? 2 : sequence.startsWith('\x9b') ? 1 : 0
  if (!at) {
    return 0
  }
  while (sequence[at] === '0') {
    at++
  }
  if (sequence.startsWith('6n', at)) {
    return at + 2
  }
  return at === sequence.length || sequence.slice(at) === '6' ? -1 : 0
}

function nextQueryCandidate(input: string, offset: number): number {
  for (let index = offset; index < input.length; index++) {
    if (input[index] === '\x1b' || input[index] === '\x9b') {
      return index
    }
  }
  return -1
}

/** Removes startup queries from renderer-bound output after the daemon answers them. */
export class StartupDeviceAttributesQueryFilter {
  private pending = ''

  constructor(private readonly includeCursor = false) {}

  accept(data: string): string {
    const input = this.pending + data
    this.pending = ''
    let output = ''
    let offset = 0

    while (offset < input.length) {
      const candidate = this.includeCursor
        ? nextQueryCandidate(input, offset)
        : input.indexOf('\x1b', offset)
      if (candidate === -1) {
        output += input.slice(offset)
        break
      }
      output += input.slice(offset, candidate)
      const tail = input.slice(candidate)
      const queryLength =
        PRIMARY_DEVICE_ATTRIBUTES_QUERY_SEQUENCES.find((value) => tail.startsWith(value))?.length ??
        (this.includeCursor ? cursorQueryLength(tail) : 0)
      if (queryLength > 0) {
        offset = candidate + queryLength
        continue
      }
      if (
        queryLength < 0 ||
        PRIMARY_DEVICE_ATTRIBUTES_QUERY_SEQUENCES.some((value) => value.startsWith(tail))
      ) {
        // Keep the pending CSI bounded even when a producer streams redundant zeroes.
        this.pending = tail.length > 32 ? tail.replace(/0+/, '0') : tail
        break
      }
      output += input[candidate]
      offset = candidate + 1
    }

    return output
  }

  release(): string {
    const pending = this.pending
    this.pending = ''
    return pending
  }
}

/** Release startup handlers so the renderer resumes query handling. */
export function installDeviceAttributesResponder(deps: {
  parser: DeviceAttributesParser
  cursor?: Terminal['buffer'] | undefined
  response: string
  reply: (data: string) => void
}): () => void {
  const handler = deps.parser.registerCsiHandler({ final: 'c' }, (params) => {
    // Secondary and tertiary queries use prefixes; unsupported primary parameters must fall through.
    const isPrimaryQuery = params.length === 0 || (params.length === 1 && params[0] === 0)
    if (!isPrimaryQuery) {
      return false
    }
    deps.reply(deps.response)
    return true
  })
  const cursor = deps.cursor
  const position =
    cursor &&
    deps.parser.registerCsiHandler({ final: 'n' }, (params) => {
      if (params.length !== 1 || params[0] !== 6) {
        return false
      }
      const { cursorX, cursorY } = cursor.active
      deps.reply(`\x1b[${cursorY + 1};${cursorX + 1}R`)
      return true
    })
  return () => {
    handler.dispose()
    position?.dispose()
  }
}
