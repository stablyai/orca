/** Answer DA1 when ConPTY startup or shell-ready gating prevents a renderer reply; bypass queued stdin. */
import type { Terminal } from '@xterm/headless'
import { PRIMARY_DEVICE_ATTRIBUTES_QUERY_SEQUENCES } from '../../../shared/terminal/protocol/queries/terminal-reply-query-extraction'

type DeviceAttributesParser = Pick<Terminal['parser'], 'registerCsiHandler'>

/** Match renderer attributes so startup gating does not change TUI capabilities. */
export const STARTUP_DA1_RESPONSE = '\x1b[?1;2c'

let maxPrimaryDa1Length = 0
for (let i = 0; i < PRIMARY_DEVICE_ATTRIBUTES_QUERY_SEQUENCES.length; i += 1) {
  const len = PRIMARY_DEVICE_ATTRIBUTES_QUERY_SEQUENCES[i].length
  if (len > maxPrimaryDa1Length) {
    maxPrimaryDa1Length = len
  }
}

function matchPrimaryDa1At(input: string, index: number): number {
  for (let i = 0; i < PRIMARY_DEVICE_ATTRIBUTES_QUERY_SEQUENCES.length; i += 1) {
    const seq = PRIMARY_DEVICE_ATTRIBUTES_QUERY_SEQUENCES[i]
    if (input.startsWith(seq, index)) {
      return seq.length
    }
  }
  return 0
}

function isPrimaryDa1Prefix(tail: string): boolean {
  for (let i = 0; i < PRIMARY_DEVICE_ATTRIBUTES_QUERY_SEQUENCES.length; i += 1) {
    if (PRIMARY_DEVICE_ATTRIBUTES_QUERY_SEQUENCES[i].startsWith(tail)) {
      return true
    }
  }
  return false
}

/** Removes startup DA1 queries from renderer-bound output after the daemon answers them. */
export class StartupDeviceAttributesQueryFilter {
  private pending = ''

  accept(data: string): string {
    const input = this.pending.length > 0 ? this.pending + data : data
    this.pending = ''
    let candidate = input.indexOf('\x1b')
    if (candidate === -1) {
      return input
    }
    let output = ''
    let copiedThrough = 0

    while (candidate !== -1) {
      const matchedLength = matchPrimaryDa1At(input, candidate)
      if (matchedLength > 0) {
        output += input.slice(copiedThrough, candidate)
        copiedThrough = candidate + matchedLength
        candidate = input.indexOf('\x1b', copiedThrough)
        continue
      }
      // Only a suffix shorter than the longest DA1 sequence can be a split prefix.
      if (input.length - candidate < maxPrimaryDa1Length) {
        const tail = input.slice(candidate)
        if (isPrimaryDa1Prefix(tail)) {
          output += input.slice(copiedThrough, candidate)
          this.pending = tail
          return output
        }
      }
      candidate = input.indexOf('\x1b', candidate + 1)
    }

    return copiedThrough === 0 ? input : output + input.slice(copiedThrough)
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
  response: () => string
  reply: (data: string) => void
}): () => void {
  const handler = deps.parser.registerCsiHandler({ final: 'c' }, (params) => {
    // Secondary and tertiary queries use prefixes; unsupported primary parameters must fall through.
    const isPrimaryQuery = params.length === 0 || (params.length === 1 && params[0] === 0)
    if (!isPrimaryQuery) {
      return false
    }
    deps.reply(deps.response())
    return true
  })
  return () => handler.dispose()
}
