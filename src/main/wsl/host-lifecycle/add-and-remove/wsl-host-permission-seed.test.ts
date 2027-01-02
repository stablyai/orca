import { describe, expect, it } from 'vitest'
import {
  AGENT_LAUNCH_PERMISSION_SEED_CAPABILITY,
  AGENT_LAUNCH_PERMISSION_SEED_V2_CAPABILITY
} from '#shared/agent-launch/contracts/agent-launch-runtime-capability'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { seedWslHostAgentPermission } from './wsl-host-permission-seed'

function harness(supportsV2: boolean) {
  const tested: string[] = []
  const sent: { method: string; params: unknown }[] = []
  return {
    tested,
    sent,
    hostSupports: async (capability: string) => {
      tested.push(capability)
      return capability === AGENT_LAUNCH_PERMISSION_SEED_CAPABILITY ||
        (supportsV2 && capability === AGENT_LAUNCH_PERMISSION_SEED_V2_CAPABILITY)
        ? ('supported' as const)
        : ('unsupported' as const)
    },
    call: async (method: string, params: unknown): Promise<RuntimeRpcResponse<unknown>> => {
      sent.push({ method, params })
      return { id: '1', ok: true, result: null, _meta: { runtimeId: 'r' } }
    }
  }
}

describe("seeding a host with a bot or desktop Don't ask default", () => {
  it("sends Don't ask to a host that supports the newer seed choices", async () => {
    const rig = harness(true)
    await expect(
      seedWslHostAgentPermission({
        ...rig,
        local: {
          agentPermissionDefault: 'dont-ask',
          agentPermissionOverrides: { claude: 'dont-ask', codex: 'full-access' }
        }
      })
    ).resolves.toBe(true)
    expect(rig.sent).toEqual([
      {
        method: 'settings.mutateAgentLaunch',
        params: {
          type: 'seed-permission',
          choice: 'dont-ask',
          overrides: { claude: 'dont-ask', codex: 'full-access' }
        }
      }
    ])
  })

  it("downgrades Don't ask to Ask for a host that only supports the first seed choices", async () => {
    const rig = harness(false)
    await expect(
      seedWslHostAgentPermission({
        ...rig,
        local: {
          agentPermissionDefault: 'dont-ask',
          agentPermissionOverrides: { claude: 'dont-ask', codex: 'full-access' }
        }
      })
    ).resolves.toBe(true)
    expect(rig.sent).toEqual([
      {
        method: 'settings.mutateAgentLaunch',
        params: {
          type: 'seed-permission',
          choice: 'ask',
          overrides: { claude: 'ask', codex: 'full-access' }
        }
      }
    ])
  })

  it('does not probe the newer seed capability when only legacy choices are seeded', async () => {
    const rig = harness(false)
    await expect(
      seedWslHostAgentPermission({
        ...rig,
        local: {
          agentPermissionDefault: 'full-access',
          agentPermissionOverrides: { claude: 'accept-edits' }
        }
      })
    ).resolves.toBe(true)
    expect(rig.tested).not.toContain(AGENT_LAUNCH_PERMISSION_SEED_V2_CAPABILITY)
    expect(rig.sent[0]?.params).toEqual({
      type: 'seed-permission',
      choice: 'full-access',
      overrides: { claude: 'accept-edits' }
    })
  })
})
