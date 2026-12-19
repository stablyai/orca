// Codex adds a thread's server keys to the server it already loads under that name, and no thread
// key removes one. So a URL over a command, or a command over a URL, fails the whole thread
// ("url is not supported for stdio in `mcp_servers.<name>`"). These keep such a server out.
import { isPlainObject } from '../agent-hooks/installation/configuration/hooks-json-read'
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

function loadedKind(server: unknown): CodexServerKind | null {
  if (!isPlainObject(server)) {
    return null
  }
  if (typeof server.command === 'string') {
    return 'command'
  }
  return typeof server.url === 'string' ? 'url' : null
}

/** Each server in a `config/read` answer, by name, with how it runs (null: neither). Null when the
 *  answer has no readable servers. */
function codexLoadedServers(configRead: unknown): Map<string, CodexServerKind | null> | null {
  const config = isPlainObject(configRead) ? configRead.config : undefined
  const loaded = isPlainObject(config) ? (config.mcp_servers ?? {}) : undefined
  if (!isPlainObject(loaded)) {
    return null
  }
  return new Map(
    Object.entries(loaded).map(([name, server]) => [name, loadedKind(server)] as const)
  )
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

/**
 * `threadConfig` without the servers a `config/read` answer for the thread's folder shows Codex
 * would refuse: its own server under the same name as the other kind. Such a server is left out and
 * the loaded one keeps the name; one of the same kind merges as before. Nothing is left out when the
 * answer can't be read: the open still catches a refusal (`openWithoutRefusedCodexServers`).
 */
export function withoutCodexMcpConflicts(
  configRead: unknown,
  threadConfig: Record<string, unknown>
): { threadConfig: Record<string, unknown>; leftOut: string[] } {
  const loaded = codexLoadedServers(configRead)
  const leftOut = loaded
    ? [...codexServerKinds(threadConfig)]
        .filter(([name, kind]) => {
          const own = loaded.get(name)
          return own !== undefined && own !== null && own !== kind
        })
        .map(([name]) => name)
    : []
  return { threadConfig: withoutCodexServers(threadConfig, leftOut), leftOut }
}

/** The server `threadConfig` adds that Codex refused to open a thread with, if that is the error. */
export function codexRefusedThreadServer(
  error: unknown,
  threadConfig: Record<string, unknown>
): string | null {
  if (
    !isCodexAppServerRequestError(error) ||
    error.code !== -32600 ||
    (error.method !== 'thread/start' &&
      error.method !== 'thread/resume' &&
      error.method !== 'thread/fork')
  ) {
    return null
  }
  const text = error.providerDiagnostic?.text ?? error.message
  const name = REFUSED_SERVER.exec(text)?.[1] ?? REFUSED_SERVER.exec(error.message)?.[1]
  return name && codexServerKinds(threadConfig).has(name) ? name : null
}

/**
 * Opens with `threadConfig`, and again without a server each time Codex refuses one this config
 * adds: a clash no earlier `config/read` showed (none made, or a config Codex loads only at open,
 * such as a project trusted as the thread starts). After the first refusal, `readConfig` (when
 * given) runs once and every clash its answer shows is left out with the refused server, so clashes
 * that read shows cost one more open, not one each. Bounded by the servers the config adds: each
 * retry removes at least one, so N added servers make at most N + 1 opens. Only Codex's definitive
 * refusal of the config retries; a timeout or any other failure ends it.
 */
export async function openWithoutRefusedCodexServers<T>(
  threadConfig: Record<string, unknown> | undefined,
  open: (threadConfig: Record<string, unknown> | undefined) => Promise<T>,
  options: { onRefused?: (name: string) => void; readConfig?: () => Promise<unknown> } = {}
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
      const names = [name]
      if (options.readConfig && leftOut.length === 0) {
        const read = await options.readConfig().catch(() => undefined)
        names.push(...withoutCodexMcpConflicts(read, config).leftOut.filter((n) => n !== name))
      }
      for (const left of names) {
        leftOut.push(left)
        options.onRefused?.(left)
      }
      config = withoutCodexServers(config, names)
    }
  }
}
