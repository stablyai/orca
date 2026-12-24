/** Answer DA1 when ConPTY startup or shell-ready gating prevents a renderer reply; bypass queued stdin. */
import type { Terminal } from '@xterm/headless'
import { PRIMARY_DEVICE_ATTRIBUTES_QUERY_SEQUENCES } from '../../../shared/terminal/protocol/queries/terminal-reply-query-extraction'
import { CONPTY_DA1_RESPONSE } from '../../../shared/terminal/protocol/queries/conpty-device-attributes'

type DeviceAttributesParser = Pick<Terminal['parser'], 'registerCsiHandler'>

/** Match renderer attributes so startup gating does not change TUI capabilities. */
export const STARTUP_DA1_RESPONSE = '\x1b[?1;2c'

/** Removes startup DA1 queries from renderer-bound output after the daemon answers them. */
export class StartupDeviceAttributesQueryFilter {
  private pending = ''

  accept(data: string): string {
    const input = this.pending + data
    this.pending = ''
    let output = ''
    let offset = 0

    while (offset < input.length) {
      const candidate = input.indexOf('\x1b', offset)
      if (candidate === -1) {
        output += input.slice(offset)
        break
      }
      output += input.slice(offset, candidate)
      const query = PRIMARY_DEVICE_ATTRIBUTES_QUERY_SEQUENCES.find((value) =>
        input.startsWith(value, candidate)
      )
      if (query) {
        offset = candidate + query.length
        continue
      }
      const tail = input.slice(candidate)
      if (PRIMARY_DEVICE_ATTRIBUTES_QUERY_SEQUENCES.some((value) => value.startsWith(tail))) {
        this.pending = tail
        break
      }
      output += '\x1b'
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

/** Release the startup handler so the renderer resumes DA1 authority. */
export function installDeviceAttributesResponder(deps: {
  parser: DeviceAttributesParser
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
  return () => handler.dispose()
}

const conptyDa1OverrideParsers = new WeakSet<DeviceAttributesParser>()

/** ConPTY 1.22+ blocks at spawn awaiting a DA1 reply; answer it, once per emulator. */
export function installConptyPrimaryDeviceAttributesOverride(
  parser: DeviceAttributesParser,
  reply: (data: string) => void
): void {
  if (conptyDa1OverrideParsers.has(parser)) {
    return
  }
  conptyDa1OverrideParsers.add(parser)
  installDeviceAttributesResponder({ parser, response: CONPTY_DA1_RESPONSE, reply })
}
