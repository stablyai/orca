import { describe, expect, it, vi } from 'vitest'
import type { PluginGitHostRelay } from './plugin-host-git-bindings'
import type { PluginHostMethodContext } from './plugin-host-method-bind'
import type { PluginHostServices } from './plugin-host-method-bindings'
import { PluginHostCallError, UNSCOPED_PLUGIN_HOST_CALL } from './plugin-host-call-scope'
import { pluginGitHostDeps } from './plugin-git-host-deps'
import { callGitOnWorkspace } from './plugin-git-host-router'
import { PLUGIN_GIT_WRITE_HOST_HANDLERS } from './plugin-host-git-write-bindings'

/**
 * A context that reaches one fake paired server. `runtimeRpc` is present because the write
 * bindings build their local half before the route decides; it must stay unused for a paired call.
 */
function context(
  relay: PluginGitHostRelay,
  scope: PluginHostMethodContext['scope'] = UNSCOPED_PLUGIN_HOST_CALL
): { ctx: PluginHostMethodContext; runtimeRpc: ReturnType<typeof vi.fn> } {
  const runtimeRpc = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these cases read only the runtimeRpc and gitHostRelay services.
  const services = { runtimeRpc, gitHostRelay: relay } as unknown as PluginHostServices
  return {
    ctx: { pluginId: 'plugin-1', surface: 'worker', services, scope },
    runtimeRpc
  }
}

function pairedRelay(overrides: Partial<PluginGitHostRelay> = {}): PluginGitHostRelay {
  return {
    resolvePairedWorktreeId: async () => ({
      worktreeId: 'repo::/home/dev/app',
      pairingRevision: 3
    }),
    callRuntimeEnvironment: vi.fn(async () => ({ ok: true })),
    ...overrides
  }
}

describe('pluginGitHostDeps', () => {
  it('TC-017-1 refuses a paired call once the plugin lost approval while the pairing was resolved', async () => {
    // Why: the address wait runs before the dispatch; a plugin disabled, revoked, kill-listed or
    // removed meanwhile must not still reach the paired server.
    let active = true
    const relay = pairedRelay({
      resolvePairedWorktreeId: async () => {
        active = false
        return { worktreeId: 'repo::/home/dev/app', pairingRevision: 3 }
      }
    })
    const { ctx } = context(relay, {
      assertActive: () => {
        if (!active) {
          throw new PluginHostCallError('consent_required', 'plugin is no longer enabled')
        }
      }
    })

    await expect(
      callGitOnWorkspace(pluginGitHostDeps(ctx), {
        workspaceId: 'identity:wt2:runtime%3Aenv-1:inst-9',
        repo: '',
        method: 'git.fetch',
        params: {},
        plugin: { key: 'plugin-1', name: 'Plugin One' }
      })
    ).rejects.toMatchObject({ code: 'consent_required' })
    expect(relay.callRuntimeEnvironment).not.toHaveBeenCalled()
  })

  it('TC-017-2 a paired write carries the calling plugin identity to the relay', async () => {
    const relay = pairedRelay()
    const { ctx, runtimeRpc } = context(relay, {
      ...UNSCOPED_PLUGIN_HOST_CALL,
      pluginName: 'Plugin One'
    })
    const prepared = PLUGIN_GIT_WRITE_HOST_HANDLERS['git.fetch'].prepare({
      workspaceId: 'identity:wt2:runtime%3Aenv-1:inst-9'
    })
    if (!prepared.ok) {
      throw new Error(prepared.issue)
    }

    await expect(prepared.execute(ctx)).resolves.toEqual({ value: { ok: true } })
    expect(relay.callRuntimeEnvironment).toHaveBeenCalledWith(
      'env-1',
      'git.fetch',
      { worktree: 'identity:wt2:local:inst-9' },
      undefined,
      3,
      { key: 'plugin-1', name: 'Plugin One' }
    )
    expect(runtimeRpc).not.toHaveBeenCalled()
  })
})
