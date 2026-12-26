import { stripAnsiEscapeSequences } from '../../../shared/terminal/protocol/escape/ansi-escape-sequences'

export function parseGlabAuthStatusHostHeader(line: string): string | undefined {
  const bareLine = line.trim()
  const hostLine = bareLine.endsWith(':') ? bareLine.slice(0, -1) : bareLine
  // Preserve non-default web ports so same-host services retain distinct identity.
  return line === bareLine && /^[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?(?::\d+)?$/.test(hostLine)
    ? hostLine.toLowerCase()
    : undefined
}

export type GlabHostWebLocation = { origin?: string; subfolder?: string; sshHost?: string }

/** Maps each host block in the output to where its web UI and SSH remotes are served. */
export function parseGlabHostWebLocations(output: string): Map<string, GlabHostWebLocation> {
  const locations = new Map<string, GlabHostWebLocation>()
  let host: string | undefined
  for (const line of stripAnsiEscapeSequences(output).split(/\r?\n/)) {
    const detail = line.trim()
    if (detail && line === line.trimStart()) {
      // Detail lines only belong to the header directly above them, never to an unrecognized one.
      host = parseGlabAuthStatusHostHeader(line)
      if (host) {
        locations.set(host, {})
      }
      continue
    }
    const location = host ? locations.get(host) : undefined
    if (!host || !location) {
      continue
    }
    const endpoint = detail.match(
      /^(?:\u2713[\t ]+)?REST API Endpoint:[\t ]+(https?:\/\/([^/\s]+?)(?::\d+)?)\/(?:(\S+?)\/)?api\/v4\/?$/
    )
    // api_host may name an API-only machine, which says nothing about the web UI.
    if (endpoint && endpoint[2].toLowerCase() === host.replace(/:\d+$/, '')) {
      location.origin = endpoint[1].toLowerCase()
    }
    // A mount configured through a path in api_host appears only in the REST endpoint.
    const subfolder = (
      detail.match(/^(?:\u2713[\t ]+)?Subfolder:[\t ]+(\S+)$/)?.[1] ?? endpoint?.[3]
    )?.replace(/^\/+|\/+$/g, '')
    if (subfolder) {
      location.subfolder = subfolder
    }
    // CI_SERVER_SHELL_SSH_PORT appends the SSH port, which remote hosts omit.
    const sshHost = detail.match(/^(?:\u2713[\t ]+)?SSH Host:[\t ]+(\S+?)(?::\d+)?$/)?.[1]
    if (sshHost) {
      location.sshHost = sshHost.toLowerCase()
    }
  }
  return locations
}

export function parseGlabAuthenticatedHosts(output: string): string[] {
  const hosts = new Set<string>()
  for (const match of stripAnsiEscapeSequences(output).matchAll(
    /^[\t ]*(?:\u2713[\t ]+)?Logged in to ([a-zA-Z0-9.-]+(?::\d+)?)[\t ]+as[\t ]+[^\s(]+/gim
  )) {
    hosts.add(match[1].toLowerCase())
  }
  return Array.from(hosts)
}
