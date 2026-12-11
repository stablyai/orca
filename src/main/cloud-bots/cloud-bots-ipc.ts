// Renderer bridge to Orca Cloud Bots: one `call` per C1 op. Main holds the bots token; the renderer
// only names the op and its params, and reads the `cloud.bots` flags from its own auth status.
import { app, ipcMain } from 'electron'
import {
  CLOUD_BOTS_CALL_ID_PATTERN,
  CLOUD_BOTS_IPC_CHANNELS,
  type CloudBotsOp,
  type CloudBotsResult
} from '../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'
import { withCloudBuildDefaults } from '../cloud-build-defaults'
import { resolveConnectorOrigin } from '../connector-cloud/connector-origin'
import { getOrcaCloudAuthConfig } from '../orca-profiles/cloud-auth/profile-cloud-auth-config'
import { z } from 'zod'
import { RunId, WorkspaceId } from '../../shared/cloud-bots/cloud-bots-wire-primitives'
import { getCloudWorkspacesService } from '../ipc/cloud-workspaces'
import { createCloudBotsClient, isCloudBotsOp, type CloudBotsClient } from './cloud-bots-client'
import {
  createBotWorkspaceOpener,
  recoveryGrantOf,
  type BotWorkspaceTarget
} from './bot-workspace-open'
import { createBotWorkspaceSessions, setBotWorkspaceSessions } from './bot-workspace-sessions'
import { createBotWorkspaceStore } from './bot-workspace-store'
import {
  activeBotsIdentity,
  botsTokenEndpoint,
  createBotsTokenCache,
  desktopBotsTokenMint
} from './cloud-bots-token-mint'

const BotWorkspaceTargetArgs = z.object({
  runId: RunId,
  workspaceId: WorkspaceId,
  /** A kept old disk (`open_saved_work`); absent for the takeover's current workspace. */
  sandboxId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,100}$/)
    .optional()
})

/** The access request for a target: a kept old disk names its sandbox. */
export const accessBody = (target: BotWorkspaceTarget, action: 'wake' | 'grant' | 'lease') => ({
  v: 1 as const,
  action,
  ...(target.sandboxId ? { sandboxId: target.sandboxId } : {})
})

const INVALID: CloudBotsResult<never> = {
  ok: false,
  error: { code: 'invalid_params', status: null }
}
const NOT_CONFIGURED: CloudBotsResult<never> = {
  ok: false,
  error: { code: 'not_available', status: null }
}

/**
 * Ops the renderer never calls: workspace access answers a 60 s assertion that only main's opener
 * spends (wake, grant, lease), so it never crosses into the renderer.
 */
const MAIN_ONLY_OPS: ReadonlySet<CloudBotsOp> = new Set(['workspaceAccess'])

/**
 * Calls a renderer can still cancel, keyed by the calling window and its `callId`, so one window
 * can neither cancel nor block another's. Each entry leaves when its call ends.
 */
export type CloudBotsInFlight = Map<string, AbortController>

const inFlightCalls: CloudBotsInFlight = new Map()

/** Which window's calls: `event.sender.id` for IPC. */
export type CloudBotsCaller = { owner: number | string; inFlight?: CloudBotsInFlight }

const inFlightKey = (owner: number | string, callId: string): string => `${owner}:${callId}`

/** Handles one `call`: an unknown op or a malformed envelope is a renderer bug, answered as such. */
export async function handleCloudBotsCall(
  client: CloudBotsClient | null,
  raw: unknown,
  { owner, inFlight = inFlightCalls }: CloudBotsCaller = { owner: 'main' }
): Promise<CloudBotsResult<unknown>> {
  if (typeof raw !== 'object' || raw === null) {
    return INVALID
  }
  const op = 'op' in raw ? raw.op : undefined
  const params = 'params' in raw ? raw.params : undefined
  const callId = 'callId' in raw ? raw.callId : undefined
  if (
    callId !== undefined &&
    (typeof callId !== 'string' ||
      !CLOUD_BOTS_CALL_ID_PATTERN.test(callId) ||
      inFlight.has(inFlightKey(owner, callId)))
  ) {
    return INVALID
  }
  if (
    !isCloudBotsOp(op) ||
    MAIN_ONLY_OPS.has(op) ||
    typeof params !== 'object' ||
    params === null
  ) {
    return INVALID
  }
  if (!client) {
    return NOT_CONFIGURED
  }
  const key = callId === undefined ? null : inFlightKey(owner, callId)
  const controller = key === null ? null : new AbortController()
  if (key !== null && controller) {
    inFlight.set(key, controller)
  }
  let result: CloudBotsResult<unknown>
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: params is an object from the renderer; the op's route checks every id it puts in a path and parses the body with the strict wire request before any request is sent.
    result = await client.call(op, params as never, controller?.signal)
  } finally {
    if (key !== null) {
      inFlight.delete(key)
    }
  }
  if (!result.ok && result.error.code === 'unreachable') {
    // Codes only: a body could quote what the user typed.
    console.warn(`[cloud-bots] ${op} unreachable (${result.error.status ?? 'no answer'})`)
  }
  return result
}

/** Aborts the caller's own in-flight `call`; an unknown, finished or other window's id is a no-op. */
export function cancelCloudBotsCall(
  raw: unknown,
  { owner, inFlight = inFlightCalls }: CloudBotsCaller
): void {
  if (typeof raw === 'string' && CLOUD_BOTS_CALL_ID_PATTERN.test(raw)) {
    inFlight.get(inFlightKey(owner, raw))?.abort()
  }
}

export function registerCloudBotsHandlers(userDataPath: string): void {
  const env = withCloudBuildDefaults(process.env)
  const auth = getOrcaCloudAuthConfig(env, app.isPackaged)
  const authConfig = auth.configured ? auth.config : null
  const identity = (): ReturnType<typeof activeBotsIdentity> => activeBotsIdentity(userDataPath)
  const client = authConfig
    ? createCloudBotsClient({
        baseUrl: resolveConnectorOrigin(env, app.isPackaged),
        identity,
        tokens: createBotsTokenCache({
          identity,
          mint: desktopBotsTokenMint(
            authConfig,
            userDataPath,
            botsTokenEndpoint(authConfig, env, app.isPackaged)
          )
        })
      })
    : null
  for (const channel of Object.values(CLOUD_BOTS_IPC_CHANNELS)) {
    ipcMain.removeHandler(channel)
  }
  ipcMain.handle(CLOUD_BOTS_IPC_CHANNELS.features, () => client?.features() ?? null)
  ipcMain.handle(CLOUD_BOTS_IPC_CHANNELS.call, (event, raw: unknown) =>
    handleCloudBotsCall(client, raw, { owner: event.sender.id })
  )
  ipcMain.handle(CLOUD_BOTS_IPC_CHANNELS.cancel, (event, raw: unknown) => {
    cancelCloudBotsCall(raw, { owner: event.sender.id })
  })
  const opener = client
    ? createBotWorkspaceOpener({
        access: async (target, action) => {
          const result = await client.call('workspaceAccess', {
            runId: target.runId,
            workspaceId: target.workspaceId,
            body: accessBody(target, action)
          })
          return result.ok
            ? {
                ok: true,
                value: { assertion: result.value.assertion, sandboxId: result.value.sandboxId }
              }
            : result
        },
        service: () => getCloudWorkspacesService().catch(() => null)
      })
    : null
  const sessions =
    client && opener
      ? createBotWorkspaceSessions({
          checkAccess: (target) =>
            client
              .call('workspaceAccess', {
                runId: target.runId,
                workspaceId: target.workspaceId,
                body: accessBody(target, 'wake')
              })
              .then((result) =>
                !result.ok &&
                result.error.code === 'forbidden' &&
                result.error.reason === 'no_takeover'
                  ? {
                      ok: false as const,
                      error: { ...result.error, code: 'takeover_not_active' as const }
                    }
                  : result
              ),
          openGrant: async (target) => recoveryGrantOf(await opener.open(target)),
          store: createBotWorkspaceStore(userDataPath),
          owner: () => {
            const current = identity()
            return current ? `${current.userId}/${current.orgId}` : null
          }
        })
      : null
  setBotWorkspaceSessions(sessions)
  ipcMain.handle(CLOUD_BOTS_IPC_CHANNELS.openWorkspace, async (_event, raw: unknown) => {
    const target = BotWorkspaceTargetArgs.safeParse(raw)
    if (!target.success) {
      return INVALID
    }
    if (!opener) {
      return NOT_CONFIGURED
    }
    const opened = await opener.open(target.data)
    if (opened.ok) {
      await sessions?.remember(opened.value.sandboxId, target.data)
    }
    return opened
  })
}
