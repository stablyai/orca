import { redactSecrets } from '../redaction'

const HIDDEN = '[redacted]'

export type McpServer = {
  name: string
  transport: 'stdio' | 'http' | 'sse' | 'unknown'
  command: string | null
  url: string | null
  envKeys: string[]
  headerKeys: string[]
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function keyNames(value: unknown): string[] {
  return isObject(value) ? Object.keys(value).map(redactSecrets) : []
}

/** The program name only: arguments and inline assignments may carry secrets. */
function commandName(command: unknown): string | null {
  if (typeof command !== 'string' || !command.trim()) {
    return null
  }
  const [program] = command.trim().split(/\s+/)
  if (program.includes('=') || program.includes('$')) {
    return HIDDEN
  }
  return redactSecrets(program.split(/[\\/]/).pop() ?? '')
}

function safeUrl(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  // A ${VAR:-default} can hold a secret, so a templated URL is not shown.
  if (value.includes('${')) {
    return HIDDEN
  }
  try {
    const url = new URL(value)
    // Some servers put the key in the path, so long mixed segments are hidden too.
    const path = url.pathname
      .split('/')
      .map((part) => (part.length >= 20 && /\d/.test(part) ? HIDDEN : part))
      .join('/')
    return redactSecrets(`${url.protocol}//${url.host}${path}`)
  } catch {
    return HIDDEN
  }
}

/** Allowlist: a field that is not built here never leaves the reader. */
export function sanitizeMcpServer(name: string, config: unknown): McpServer {
  const source = isObject(config) ? config : {}
  const declared = source.type ?? source.transport
  const transport =
    declared === 'stdio' || declared === 'http' || declared === 'sse'
      ? declared
      : source.command !== undefined
        ? 'stdio'
        : source.url !== undefined
          ? 'http'
          : 'unknown'
  return {
    name: redactSecrets(name),
    transport,
    command: commandName(source.command),
    url: safeUrl(source.url),
    envKeys: keyNames(source.env),
    headerKeys: keyNames(source.headers)
  }
}
