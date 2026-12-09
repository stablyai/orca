// Codex adds a thread's server keys to the server it already loads under that name, and no thread
// key removes one. So a URL over a command, or a command over a URL, fails the whole thread
// ("url is not supported for stdio in `mcp_servers.<name>`"). These keep such a server out.
import { isCodexAppServerRequestError } from '../codex/app-server/codex-app-server-request-error'

type CodexServerKind = 'command' | 'url'

/** The key that says how a thread's server runs: a command (stdio) or a URL. */
const SERVER_KIND_KEY = /^mcp_servers\.([^.]+)\.(command|url)$/
/** Codex's refusal of a merged server; Codex 0.171 names stdio for both directions. */
const REFUSED_SERVER =
  /\bis not supported for (?:stdio|streamable_http)\s+in `mcp_servers\.([^`.]+)`/

/** The servers `threadConfig` adds, by name, with how each runs. */
function codexServerKinds(threadConfig: Record<string, unknown>): Map<string, CodexServerKind> {
  const kinds = new Map<string, CodexServerKind>()
  for (const key of Object.keys(threadConfig)) {
    const match = SERVER_KIND_KEY.exec(key)
    if (match) {
      kinds.set(match[1], match[2] === 'url' ? 'url' : 'command')
    }
  }
  return kinds
}

/**
 * `threadConfig` without the `names` servers' keys. A key turning one off stays (a read-only run
 * turns off every server Codex loads, the owner's same-named one too): it adds no server.
 */
function withoutCodexServers(
  threadConfig: Record<string, unknown>,
  names: readonly string[]
): Record<string, unknown> {
  if (names.length === 0) {
    return threadConfig
  }
  const prefixes = names.map((name) => `mcp_servers.${name}.`)
  return Object.fromEntries(
    Object.entries(threadConfig).filter(
      ([key, value]) =>
        (key.endsWith('.enabled') && value === false) || !prefixes.some((at) => key.startsWith(at))
    )
  )
}

/** The server `threadConfig` adds that Codex refused to open a thread with, if that is the error. */
export function codexRefusedThreadServer(
  error: unknown,
  threadConfig: Record<string, unknown>
): string | null {
  if (
    !isCodexAppServerRequestError(error) ||
    error.code !== -32600 ||
    (error.method !== 'thread/start' && error.method !== 'thread/resume')
  ) {
    return null
  }
  const text = error.providerDiagnostic?.text ?? error.message
  const name = REFUSED_SERVER.exec(text)?.[1] ?? REFUSED_SERVER.exec(error.message)?.[1]
  return name && codexServerKinds(threadConfig).has(name) ? name : null
}

/**
 * Opens with `threadConfig`, and again without a server each time Codex refuses one this config
 * adds. No config/read comes first: an open with no clash costs one request, and only a clash, which
 * Codex can also meet in a config it loads only at open (a project trusted as the thread starts),
 * costs a second. Bounded by the servers the config adds: each retry removes one, so N added
 * servers make at most N + 1 opens. Only Codex's definitive refusal of the config retries; a
 * timeout or any other failure ends it.
 */
export async function openWithoutRefusedCodexServers<T>(
  threadConfig: Record<string, unknown> | undefined,
  open: (threadConfig: Record<string, unknown> | undefined) => Promise<T>,
  onRefused?: (name: string) => void
): Promise<{ opened: T; leftOut: string[] }> {
  const leftOut: string[] = []
  let config = threadConfig
  for (;;) {
    try {
      return { opened: await open(config), leftOut }
    } catch (error) {
      const name = config ? codexRefusedThreadServer(error, config) : null
      if (!config || !name) {
        throw error
      }
      leftOut.push(name)
      onRefused?.(name)
      config = withoutCodexServers(config, [name])
    }
  }
}
