import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { isFloatingWorkspaceId } from '../../../shared/workspace/identity/floating-workspace-worktree'
import { readNodeFileWithinLimit } from '../../../shared/file-content/node-bounded-file-reader'
import { windowsFsPath } from '../../wsl/filesystem/wsl-unc-drive-fs-path'
import { parseOrcaYaml } from '../../../shared/workspace-setup/orca-yaml'
import { MAX_ORCA_YAML_BYTES } from '../../../shared/workspace-setup/orca-yaml-file-limit'
import { isPlainObject } from '../../agent-hooks/installation/configuration/hooks-json-read'
import { CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS } from '../../codex-cli/codex-read-only-app-server-args'
import {
  runCodexAppServerSession,
  type CodexAppServerInvocation
} from '../app-server/codex-app-server-session'

const ConfigRead = lazyZodSchema(() => {
  // Preserve names such as "__proto__": we must account for every configured server.
  const config = z.object({
    mcp_servers: z.custom<Record<string, unknown>>(isPlainObject).optional()
  })
  return z.object({
    config,
    layers: z.array(
      z.object({
        config,
        disabledReason: z.string().nullish(),
        name: z.object({ type: z.string() }).optional()
      })
    ),
    origins: z.record(z.string(), z.object({ name: z.object({ type: z.string() }) }))
  })
})
const Server = lazyZodSchema(() =>
  z.object({
    command: z.string().optional(),
    url: z.string().optional(),
    bearer_token_env_var: z.string().nullish(),
    http_headers: z.custom<Record<string, unknown>>(isPlainObject).nullish(),
    env_http_headers: z.custom<Record<string, unknown>>(isPlainObject).nullish(),
    enabled: z.boolean().optional(),
    required: z.boolean().optional()
  })
)
const ServerEnabled = lazyZodSchema(() => z.object({ enabled: z.boolean().optional() }))
const OVERRIDABLE_SERVER_NAME = /^[A-Za-z0-9_:@/-]+$/
const CONFIG_TIMEOUT_MS = 10_000
export type CodexWorkspaceMcpServer = { name: string; canSignIn: boolean }
export type CodexWorkspaceMcpInventory = {
  namedStatus: boolean
  servers: readonly CodexWorkspaceMcpServer[]
}
type CodexWorkspaceMcpPlan = {
  args: string[]
  configured: string[]
  admitted: CodexWorkspaceMcpServer[]
}

export async function readCodexWorkspaceMcpAllowlist(
  workspaceId: string | undefined,
  workspaceDirectory: () => Promise<string>
): Promise<string[] | undefined> {
  if (!workspaceId || isFloatingWorkspaceId(workspaceId)) {
    return undefined
  }
  try {
    const directory = await workspaceDirectory()
    const { buffer } = await readNodeFileWithinLimit(
      windowsFsPath(join(directory, 'orca.yaml')),
      MAX_ORCA_YAML_BYTES,
      { regularFileOnly: true }
    )
    return parseOrcaYaml(buffer.toString('utf-8'))?.worktree?.codexMcpAllowlist
  } catch {
    // Match other Orca workspace defaults when the project file cannot be read.
    return undefined
  }
}

/** Read Codex's own trusted configuration without opening a thread or asking for MCP inventory. */
export async function codexWorkspaceMcpArgs(
  launch: Pick<CodexAppServerInvocation, 'command' | 'args' | 'cliPath' | 'env' | 'envToDelete'> & {
    cwd: string
  },
  allowlist: readonly string[]
): Promise<CodexWorkspaceMcpPlan> {
  const readConfig = await runCodexAppServerSession(
    {
      ...launch,
      args: [...launch.args, ...CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS],
      timeoutMs: CONFIG_TIMEOUT_MS,
      experimentalApi: true,
      treeKillOnFinish: true
    },
    ({ request }) => request('config/read', { cwd: launch.cwd, includeLayers: true })
  ).catch((cause: unknown) => {
    throw new Error("Orca couldn't read Codex’s MCP configuration for this workspace.", { cause })
  })
  const parsed = ConfigRead.safeParse(readConfig)
  if (!parsed.success) {
    throw new Error("Orca couldn't verify Codex’s MCP configuration for this workspace.")
  }
  return codexWorkspaceMcpOverrides(parsed.data, allowlist)
}

export function codexWorkspaceMcpOverrides(
  { config, layers, origins }: z.infer<typeof ConfigRead>,
  allowlist: readonly string[]
): CodexWorkspaceMcpPlan {
  const servers = Object.entries(config.mcp_servers ?? {}).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0
  )
  const selected = new Set(allowlist)
  const args: string[] = []
  const admitted: CodexWorkspaceMcpServer[] = []
  for (const [name, value] of servers) {
    const server = Server.parse(value)
    if (server.enabled === false) {
      continue
    }
    if (server.command === undefined) {
      if (server.url !== undefined) {
        const hasAuthorizationHeader = [
          ...Object.keys(server.http_headers ?? {}),
          ...Object.keys(server.env_http_headers ?? {})
        ].some((header) => header.toLowerCase() === 'authorization')
        admitted.push({ name, canSignIn: !server.bearer_token_env_var && !hasAuthorizationHeader })
      }
      continue
    }
    const key = `mcp_servers.${name}.enabled`
    const disabled = layers.some(
      (layer) =>
        !layer.disabledReason &&
        ServerEnabled.safeParse(layer.config.mcp_servers?.[name]).data?.enabled === false
    )
    if (!disabled && (server.required || selected.has(name))) {
      admitted.push({ name, canSignIn: false })
      continue
    }
    const serverName = JSON.stringify(name.slice(0, 100))
    if (
      Object.entries(origins).some(
        ([path, { name: source }]) =>
          (path === `mcp_servers.${name}` || path.startsWith(`mcp_servers.${name}.`)) &&
          isLegacyManagedSource(source.type)
      ) ||
      layers.some(
        (layer) =>
          !layer.disabledReason &&
          isLegacyManagedSource(layer.name?.type) &&
          Object.hasOwn(layer.config.mcp_servers ?? {}, name)
      )
    ) {
      throw new Error(`Managed Codex configuration keeps MCP server ${serverName} enabled.`)
    }
    if (!OVERRIDABLE_SERVER_NAME.test(name)) {
      throw new Error(
        `Orca can't disable Codex MCP server ${serverName} for this workspace. Rename the server or disable it in Codex's configuration.`
      )
    }
    args.push('-c', `${key}=false`)
  }
  return { args, configured: servers.map(([name]) => name), admitted }
}

function isLegacyManagedSource(type: string | undefined): boolean {
  return type === 'legacyManagedConfigTomlFromFile' || type === 'legacyManagedConfigTomlFromMdm'
}
