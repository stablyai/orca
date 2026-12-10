import { stripAnsiEscapeSequences } from '../../../shared/terminal/protocol/escape/ansi-escape-sequences'

export function parseGlabAuthStatusHostHeader(line: string): string | undefined {
  const bareLine = line.trim()
  const hostLine = bareLine.endsWith(':') ? bareLine.slice(0, -1) : bareLine
  // Preserve non-default web ports so same-host services retain distinct identity.
  return line === bareLine && /^[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?(?::\d+)?$/.test(hostLine)
    ? hostLine.toLowerCase()
    : undefined
}

/** Maps each host block in the output to its subfolder, or undefined when the block has none. */
export function parseGlabHostSubfolders(output: string): Map<string, string | undefined> {
  const subfolders = new Map<string, string | undefined>()
  let host: string | undefined
  for (const line of stripAnsiEscapeSequences(output).split(/\r?\n/)) {
    const detail = line.trim()
    if (detail && line === line.trimStart()) {
      // Detail lines only belong to the header directly above them, never to an unrecognized one.
      host = parseGlabAuthStatusHostHeader(line)
      if (host) {
        subfolders.set(host, undefined)
      }
      continue
    }
    // A mount configured through a path in api_host appears only in the REST endpoint.
    const subfolder = (
      detail.match(/^(?:\u2713[\t ]+)?Subfolder:[\t ]+(\S+)$/)?.[1] ??
      detail.match(
        /^(?:\u2713[\t ]+)?REST API Endpoint:[\t ]+https?:\/\/[^/\s]+\/(\S+?)\/api\/v4\/?$/
      )?.[1]
    )?.replace(/^\/+|\/+$/g, '')
    if (host && subfolder) {
      subfolders.set(host, subfolder)
    }
  }
  return subfolders
}
