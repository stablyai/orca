import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { realpath } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { z } from 'zod'
import { assertKnownCodexPolicy, SERVER_NAME } from './worker-lifecycle-codex-command'

const absolutePath = lazyZodSchema(() =>
  z.string().refine((path) => isAbsolute(path) && !path.includes('\0'))
)
const source = lazyZodSchema(() =>
  z.discriminatedUnion('type', [
    z.object({ type: z.literal('system'), file: absolutePath }).strict(),
    z
      .object({ type: z.literal('user'), file: absolutePath, profile: z.null().optional() })
      .strict(),
    z.object({ type: z.literal('project'), dotCodexFolder: absolutePath }).strict(),
    z.object({ type: z.literal('sessionFlags') }).strict()
  ])
)
const origin = lazyZodSchema(() => z.object({ name: source, version: z.string().min(1) }))
const configuration = lazyZodSchema(() =>
  z.object({
    config: z.object({
      approval_policy: z.literal('on-request'),
      sandbox_mode: z.literal('workspace-write'),
      approvals_reviewer: z.literal('user').nullish(),
      sandbox_workspace_write: z
        .object({
          writable_roots: z.array(z.string()).length(0),
          network_access: z.literal(false),
          exclude_tmpdir_env_var: z.boolean(),
          exclude_slash_tmp: z.boolean()
        })
        .strict(),
      default_permissions: z.null().optional(),
      permissions: z.null().optional(),
      mcp_servers: z.record(z.string(), z.unknown()).nullish()
    }),
    origins: z.record(z.string(), origin),
    layers: z
      .array(
        origin.extend({
          config: z.record(z.string(), z.unknown()),
          disabledReason: z.string().nullish()
        })
      )
      .max(128)
  })
)
const unmanaged = lazyZodSchema(() =>
  z
    .object({
      supportsIndependentSpeedModes: z.literal(true),
      requirements: z.null()
    })
    .strict()
)

function sourcePath(layer: z.infer<typeof source>): string | undefined {
  if (layer.type === 'sessionFlags') {
    return undefined
  }
  return layer.type === 'project' ? join(layer.dotCodexFolder, 'config.toml') : layer.file
}

async function existingRealpath(path: string): Promise<string | undefined> {
  try {
    return await realpath(path)
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return undefined
    }
    throw error
  }
}

/** Inspect actual loaded layers, including disabled ones; requirements alone omit cloud config. */
export async function validateWorkerLifecyclePolicySnapshot(
  rawConfig: unknown,
  rawRequirements: unknown,
  configPaths: readonly string[]
): Promise<void> {
  unmanaged.parse(rawRequirements)
  const snapshot = configuration.parse(rawConfig)
  if (Object.hasOwn(snapshot.config.mcp_servers ?? {}, SERVER_NAME)) {
    throw new Error('Worker lifecycle MCP configuration collides.')
  }
  const knownPaths = new Set(configPaths.map((path) => absolutePath.parse(path)))
  const knownRealpaths = new Set(
    (await Promise.all([...knownPaths].map(existingRealpath))).filter(
      (path): path is string => path !== undefined
    )
  )
  const originPaths = new Set(Object.values(snapshot.origins).map(({ name }) => sourcePath(name)))
  for (const path of originPaths) {
    if (path === undefined) {
      continue
    }
    const resolved = await existingRealpath(path)
    if (resolved === undefined || !knownRealpaths.has(resolved)) {
      throw new Error('Worker lifecycle configuration source was not inspected.')
    }
  }
  for (const layer of snapshot.layers) {
    const path = sourcePath(layer.name)
    if (path !== undefined) {
      const resolved = await existingRealpath(path)
      // Codex emits empty system/user layers even when their files do not exist.
      const knownEmptyMissing =
        (layer.name.type === 'system' || layer.name.type === 'user') &&
        knownPaths.has(path) &&
        Object.keys(layer.config).length === 0 &&
        !originPaths.has(path)
      if (resolved === undefined ? !knownEmptyMissing : !knownRealpaths.has(resolved)) {
        throw new Error('Worker lifecycle configuration source was not inspected.')
      }
    }
    assertKnownCodexPolicy(layer.config)
    const servers = layer.config.mcp_servers
    if (servers && typeof servers === 'object' && Object.hasOwn(servers, SERVER_NAME)) {
      throw new Error('Worker lifecycle MCP configuration collides.')
    }
  }
}
