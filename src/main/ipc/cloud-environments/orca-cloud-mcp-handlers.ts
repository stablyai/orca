// IPC for window.api.orcaCloudMcp: Orca Cloud MCP servers (P2). Every call answers a Result. Desktop IPC
// only (no runtime RPC method), so paired clients and teammates never reach it, and no header value ever
// comes back to the renderer.
import { ipcMain } from 'electron'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import {
  cloudMcpError,
  type OrcaCloudMcpResult
} from '../../../shared/hosted-sandbox/cloud-mcp-server-api'
import {
  CLOUD_MCP_HEADER_NAME,
  CLOUD_MCP_SERVER_ID,
  CLOUD_MCP_SERVER_NAME,
  type CloudMcpServerUpdateInput
} from '../../../shared/hosted-sandbox/cloud-mcp-server-wire'
import { CLOUD_PROJECT_ID } from '../../../shared/hosted-sandbox/cloud-project-wire'
import { installHostedEnvironmentService } from '../../hosted-sandbox/environments/hosted-environment-install'
import {
  HostedEnvironmentRequestError,
  HostedEnvironmentUserError
} from '../../hosted-sandbox/environments/hosted-environment-http'
import {
  createCloudMcpServerClient,
  type CloudMcpServerClient
} from '../../hosted-sandbox/cloud-mcp/cloud-mcp-server-client'
import { cloudMcpCreateInput } from '../../hosted-sandbox/cloud-mcp/cloud-mcp-publish'
import { readLocalMcpServer } from '../../hosted-sandbox/cloud-mcp/cloud-mcp-local-server'

const ServerId = lazyZodSchema(() => z.string().regex(CLOUD_MCP_SERVER_ID))
// Only this desktop's own loopback listener (remote-oauth-loopback.ts) may receive the code.
const Loopback = lazyZodSchema(() => z.string().regex(/^http:\/\/127\.0\.0\.1:\d{4,5}\/callback$/))
const FlowId = lazyZodSchema(() => z.string().regex(/^mcpf_[0-9a-f]{32}$/))
const Query = lazyZodSchema(() => z.string().max(8192))
const LocalId = lazyZodSchema(() => z.string().min(1).max(128))
const ProjectId = lazyZodSchema(() => z.string().regex(CLOUD_PROJECT_ID).nullable())
const Publish = lazyZodSchema(() =>
  z.strictObject({ owner: z.enum(['org', 'you']), projectId: ProjectId, sendValues: z.boolean() })
)
// The control plane checks every field again; this bounds what crosses IPC.
const Update = lazyZodSchema(() =>
  z.strictObject({
    name: z.string().regex(CLOUD_MCP_SERVER_NAME).optional(),
    projectId: ProjectId.optional(),
    url: z.string().max(2048).optional(),
    command: z.string().max(512).optional(),
    args: z.array(z.string().max(1024)).max(64).optional(),
    envNames: z.array(z.string().max(128)).max(50).optional(),
    agentsOff: z.array(z.string().max(64)).max(32).optional(),
    headers: z
      .record(
        z.string().regex(CLOUD_MCP_HEADER_NAME),
        z
          .string()
          .max(8 * 1024)
          .nullable()
      )
      .optional(),
    expectedRevision: z.number().int().positive().optional()
  })
)

const CHANNELS = [
  'orcaCloudMcp:isAvailable',
  'orcaCloudMcp:list',
  'orcaCloudMcp:publish',
  'orcaCloudMcp:update',
  'orcaCloudMcp:remove',
  'orcaCloudMcp:signIn',
  'orcaCloudMcp:finishSignIn',
  'orcaCloudMcp:signOut'
] as const

async function result<T>(work: () => Promise<T>): Promise<OrcaCloudMcpResult<T>> {
  try {
    return { ok: true, data: await work() }
  } catch (error) {
    if (error instanceof HostedEnvironmentUserError) {
      return {
        ok: false,
        error: {
          code: error.code,
          ...(error.reason ? { reason: error.reason } : {}),
          message: error.message
        }
      }
    }
    if (error instanceof HostedEnvironmentRequestError) {
      return { ok: false, error: cloudMcpError(error.code, error.reason) }
    }
    // Never the error's message: a failed publish may have held a header value.
    console.warn('[cloud-mcp] unexpected failure:', error instanceof Error ? error.name : 'unknown')
    return { ok: false, error: cloudMcpError('unavailable') }
  }
}

const invalid = <T>(field: string): OrcaCloudMcpResult<T> => ({
  ok: false,
  error: cloudMcpError('invalid_request', field)
})

let registered = false

/** Idempotent. */
export function registerOrcaCloudMcpHandlers(): void {
  if (registered) {
    return
  }
  registered = true
  let cached: { value: CloudMcpServerClient | null } | null = null
  const client = (): CloudMcpServerClient => {
    if (!cached) {
      const config = installHostedEnvironmentService().controlPlane()
      cached = {
        value: config
          ? createCloudMcpServerClient({
              baseUrl: config.controlPlaneUrl,
              getAccessToken: config.getAccessToken,
              fetch: config.fetch
            })
          : null
      }
    }
    if (!cached.value) {
      throw new HostedEnvironmentRequestError('not_configured', null, 'Orca Cloud is not set up.')
    }
    return cached.value
  }
  for (const channel of CHANNELS) {
    ipcMain.removeHandler(channel)
  }
  ipcMain.handle(
    'orcaCloudMcp:isAvailable',
    () => installHostedEnvironmentService().controlPlane() !== null
  )
  ipcMain.handle('orcaCloudMcp:list', () => result(() => client().list()))
  ipcMain.handle('orcaCloudMcp:publish', (_event, localId: unknown, to: unknown) => {
    const id = LocalId.safeParse(localId)
    const target = Publish.safeParse(to)
    if (!id.success || !target.success) {
      return invalid('publish')
    }
    return result(async () =>
      client().create(cloudMcpCreateInput(await readLocalMcpServer(id.data), target.data))
    )
  })
  ipcMain.handle('orcaCloudMcp:update', (_event, serverId: unknown, patch: unknown) => {
    const id = ServerId.safeParse(serverId)
    const body = Update.safeParse(patch)
    if (!id.success || !body.success) {
      return invalid('update')
    }
    return result(() => client().update(id.data, body.data as CloudMcpServerUpdateInput))
  })
  ipcMain.handle('orcaCloudMcp:remove', (_event, serverId: unknown) => {
    const id = ServerId.safeParse(serverId)
    return id.success ? result(() => client().remove(id.data)) : invalid('server_id')
  })
  ipcMain.handle('orcaCloudMcp:signIn', (_event, serverId: unknown, redirectUri: unknown) => {
    const id = ServerId.safeParse(serverId)
    const redirect = Loopback.safeParse(redirectUri)
    return id.success && redirect.success
      ? result(() => client().signIn(id.data, redirect.data))
      : invalid('sign_in')
  })
  ipcMain.handle(
    'orcaCloudMcp:finishSignIn',
    (_event, serverId: unknown, flowId: unknown, query: unknown) => {
      const id = ServerId.safeParse(serverId)
      const flow = FlowId.safeParse(flowId)
      const text = Query.safeParse(query)
      return id.success && flow.success && text.success
        ? result(() => client().finishSignIn(id.data, flow.data, text.data))
        : invalid('sign_in')
    }
  )
  ipcMain.handle('orcaCloudMcp:signOut', (_event, serverId: unknown) => {
    const id = ServerId.safeParse(serverId)
    return id.success ? result(() => client().signOut(id.data)) : invalid('server_id')
  })
}
