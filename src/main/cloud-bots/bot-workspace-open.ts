// Opening a taken-over cloud bot workspace (DESIGN 4.4.5): the paired-cloud-workspace path, with a
// fresh `x-orca-bot-access` assertion from the connector on each Sandbox Control call (wake, device
// grant, and the lease the paired-workspace heartbeat renews). The relay hop needs none. Assertions live 60 s, so none is ever cached.
import type {
  CloudBotsFailure,
  CloudBotsResult
} from '../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'
import type { CloudWorkspacesService } from '../cloud-workspaces/cloud-workspaces-service'

export const BOT_ACCESS_HEADER = 'x-orca-bot-access'

type AccessAction = 'wake' | 'grant' | 'lease'
type Assertion = { assertion: string; sandboxId?: string }

export type BotWorkspaceTarget = { runId: string; workspaceId: string }

export type BotWorkspaceOpened = { sandboxId: string; grantId: string; pairingCode: string }

export type BotWorkspaceOpenerDeps = {
  access: (target: BotWorkspaceTarget, action: AccessAction) => Promise<CloudBotsResult<Assertion>>
  service: () => Promise<CloudWorkspacesService | null>
}

/**
 * Sandbox Control refuses with 403 when the takeover isn't active or the writer generation moved
 * on; both read as the connector's own codes so the renderer says "Take over first" or "Your
 * takeover ended".
 */
function sandboxRefusal(result: {
  error: string
  reason?: string
  status?: number
}): CloudBotsFailure {
  if (result.status === 403) {
    const ended = result.reason === 'writer_generation_mismatch' || result.error === 'revoked'
    return { code: ended ? 'writer_generation_mismatch' : 'takeover_not_active', status: 403 }
  }
  return { code: result.status ? 'unavailable' : 'unreachable', status: result.status ?? null }
}

export function createBotWorkspaceOpener(deps: BotWorkspaceOpenerDeps) {
  const withAssertion = async <T>(
    target: BotWorkspaceTarget,
    action: AccessAction,
    run: (
      service: CloudWorkspacesService,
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
    const access = await deps.access(target, action)
    if (!access.ok) {
      return access
    }
    const { assertion, sandboxId } = access.value
    if (!sandboxId) {
      return { ok: false, error: { code: 'unreachable', status: null } }
    }
    const result = await run(service, sandboxId, { [BOT_ACCESS_HEADER]: assertion })
    return result.ok
      ? { ok: true, value: { ...result.value, sandboxId } }
      : { ok: false, error: sandboxRefusal(result) }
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
