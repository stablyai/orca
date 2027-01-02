// The claude.ai connectors a chat loads come from its account online; only Claude can name them.
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { BoundedMap } from '#shared/collections/bounded-map'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { asPlainRecord } from '#shared/validation/plain-record'
import type { ClaudeMcpControls } from '../../sdk-transport/claude-agent-sdk-control-requests'
import type { ClaudeStructuredLaunch } from '../launch/claude-structured-launch-types'
import { isRootClaudeFrame } from '../turns/claude-turn-opening'

const MAX_REPORTS = 256

const reports = new BoundedMap<string, readonly string[]>({ maxEntries: MAX_REPORTS })

// By folder too: its settings can keep connectors out.
const reportKey = (configDir: string | null, folder: string): string =>
  [configDir ?? join(homedir(), '.claude'), folder]
    .map((path) => normalizeRuntimePathForComparison(resolve(path)))
    .join('\0')

/** Claude also names connectors nobody ever connected, as needing a sign-in. */
function connectorNames(servers: readonly unknown[]): string[] {
  return servers.flatMap((entry) => {
    const server = asPlainRecord(entry)
    return typeof server?.name === 'string' &&
      server.name.startsWith('claude.ai ') &&
      server.status !== 'needs-auth'
      ? [server.name]
      : []
  })
}

/** What the last chat of the account in `folder` loaded; undefined until one ran since Orca started. */
export const reportedClaudeAiConnectors = (
  configDir: string | null,
  folder: string
): readonly string[] | undefined => reports.get(reportKey(configDir, folder))

/** Reads the connectors from one Claude process's frames. */
export function observeClaudeAiConnectors() {
  let started = false
  let askAtTurnEnd = false
  return (
    message: Record<string, unknown>,
    launch: Pick<ClaudeStructuredLaunch, 'claudeConfigDir' | 'cwd' | 'readOnly'> | null,
    mcp: Pick<ClaudeMcpControls, 'status'> | undefined
  ): void => {
    // A bot's tidy-up run loads no servers in the same folder.
    if (!launch || launch.readOnly || !isRootClaudeFrame(message)) {
      return
    }
    const report = (servers: readonly unknown[]): void => {
      reports.set(reportKey(launch.claudeConfigDir, launch.cwd), connectorNames(servers))
    }
    if (
      message.type === 'system' &&
      message.subtype === 'init' &&
      Array.isArray(message.mcp_servers)
    ) {
      // Claude doesn't wait for claude.ai before its first turn, so none there proves nothing yet.
      askAtTurnEnd = !started && connectorNames(message.mcp_servers).length === 0
      started = true
      if (!askAtTurnEnd) {
        report(message.mcp_servers)
      }
    } else if (message.type === 'result' && askAtTurnEnd && mcp) {
      askAtTurnEnd = false
      mcp.status().then(report, () => {})
    }
  }
}
