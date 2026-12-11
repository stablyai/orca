// Opening a taken-over cloud bot workspace (DESIGN 4.4.5): the paired-cloud-workspace path, with a
// fresh `x-orca-bot-access` assertion from the connector on each Sandbox Control call (wake, device
// grant, and the lease the paired-workspace heartbeat renews). The relay hop needs none.
// Assertions live 60 s, so none is ever cached.
import type {
  CloudBotsFailure,
  CloudBotsResult
} from '../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'
import type { CloudWorkspacesService } from '../cloud-workspaces/cloud-workspaces-service'

export const BOT_ACCESS_HEADER = 'x-orca-bot-access'

type AccessAction = 'wake' | 'grant' | 'lease'
type Assertion = { assertion: string; sandboxId?: string }

/**
 * A bot workspace to open: the takeover's current one, or with `sandboxId` a kept old disk
 * (`open_saved_work`, read-only, for the person whose work was saved there).
 */
export type BotWorkspaceTarget = { runId: string; workspaceId: string; sandboxId?: string }

export type BotWorkspaceOpened = { sandboxId: string; grantId: string; pairingCode: string }

/** The paired-workspace calls a bot workspace needs, each taking the assertion header. */
export type BotWorkspaceService = Pick<
  CloudWorkspacesService,
  'wake' | 'openGrant' | 'setLeaseHeaders'
>

export type BotWorkspaceOpenerDeps = {
  access: (target: BotWorkspaceTarget, action: AccessAction) => Promise<CloudBotsResult<Assertion>>
  service: () => Promise<BotWorkspaceService | null>
}

/** Sandbox Control's 403 reasons (WS-5): a fresh assertion fixes the last two, once. */
const REMINT_REASONS: ReadonlySet<string> = new Set([
  'writer_generation_stale',
  'assertion_expired'
])

/**
 * `no_takeover`: the caller isn't the writer any more (handed back, revoked, someone else took
 * over). A 404 is Sandbox Control's answer to anything it won't discuss with a bot row.
 */
function sandboxRefusal(result: {
  error: string
  reason?: string
  status?: number
}): CloudBotsFailure {
  if (result.status === 403) {
    return { code: 'takeover_not_active', reason: result.reason ?? 'no_takeover', status: 403 }
  }
  if (result.status === 404) {
    return { code: 'not_found', status: 404 }
  }
  return { code: result.status ? 'unavailable' : 'unreachable', status: result.status ?? null }
}

/** The cloud pairing recovery's grant shape: 403/404 read as access lost, the rest as transient. */
export function recoveryGrantOf(
  result: CloudBotsResult<BotWorkspaceOpened>
):
  | { ok: true; value: { grantId: string; pairingCode: string } }
  | { ok: false; status?: number; error: string } {
  if (result.ok) {
    return {
      ok: true,
      value: { grantId: result.value.grantId, pairingCode: result.value.pairingCode }
    }
  }
  const { error } = result
  if (error.code === 'takeover_not_active' && !error.retryable) {
    return { ok: false, status: 403, error: 'no_takeover' }
  }
  return { ok: false, ...(error.status === 404 ? { status: 404 } : {}), error: error.code }
}

export function createBotWorkspaceOpener(deps: BotWorkspaceOpenerDeps) {
  const withAssertion = async <T>(
    target: BotWorkspaceTarget,
    action: AccessAction,
    run: (
      service: BotWorkspaceService,
      sandboxId: string,
      headers: Record<string, string>
    ) => Promise<
      { ok: true; value: T } | { ok: false; error: string; reason?: string; status?: number }
    >
  ): Promise<CloudBotsResult<T & { sandboxId: string }>> => {
    const service = await deps.service()
    if (!service) {
      return { ok: false, error: { code: 'not_available', status: null } }
    }
    for (let attempt = 0; ; attempt++) {
      const access = await deps.access(target, action)
      if (!access.ok) {
        // The connector says `forbidden` + `no_takeover` (retryable while still fencing).
        const { error } = access
        return error.code === 'forbidden' && error.reason === 'no_takeover'
          ? { ok: false, error: { ...error, code: 'takeover_not_active' } }
          : access
      }
      const { assertion, sandboxId } = access.value
      if (!sandboxId) {
        return { ok: false, error: { code: 'unreachable', status: null } }
      }
      const result = await run(service, sandboxId, { [BOT_ACCESS_HEADER]: assertion })
      if (result.ok) {
        return { ok: true, value: { ...result.value, sandboxId } }
      }
      if (attempt > 0 || result.status !== 403 || !REMINT_REASONS.has(result.reason ?? '')) {
        return { ok: false, error: sandboxRefusal(result) }
      }
    }
  }

  return {
    /** Wake, then a single-device grant whose pairing link goes to the normal add-server path. */
    async open(target: BotWorkspaceTarget): Promise<CloudBotsResult<BotWorkspaceOpened>> {
      const woke = await withAssertion(target, 'wake', async (service, sandboxId, headers) => {
        const result = await service.wake(sandboxId, headers)
        return result.ok ? { ok: true, value: {} } : result
      })
      if (!woke.ok) {
        return woke
      }
      const granted = await withAssertion(target, 'grant', (service, sandboxId, headers) =>
        service.openGrant(sandboxId, headers)
      )
      if (granted.ok) {
        // The paired-workspace heartbeat renews it while it's in front, with a fresh assertion.
        const service = await deps.service()
        service?.setLeaseHeaders(granted.value.sandboxId, async () => {
          const lease = await deps.access(target, 'lease')
          return lease.ok ? { [BOT_ACCESS_HEADER]: lease.value.assertion } : null
        })
      }
      return granted
    }
  }
}

export type BotWorkspaceOpener = ReturnType<typeof createBotWorkspaceOpener>
