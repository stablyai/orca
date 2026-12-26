// A host that strips the strict flag could start an unintended terminal with the caller's prompt.
import { describe, expect, it, vi } from 'vitest'
import {
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY
} from '#shared/agent-launch/contracts/agent-launch-runtime-capability'
import { RuntimeClient } from '../runtime/client'
import { callAgentLaunch, readCliAgentLaunch } from './agent-launch-request'

describe('strict chat-only agent launch (--surface chat --no-fallback)', () => {
  it('rejects an older execution host before sending a strict launch', async () => {
    const launch = readCliAgentLaunch(
      new Map<string, string | boolean>([
        ['surface', 'chat'],
        ['no-fallback', true]
      ]),
      'codex',
      { createsWorktree: false }
    )
    const client = new RuntimeClient(process.cwd(), undefined, null, null)
    const dispatch = vi.spyOn(client, 'call').mockRejectedValue(new Error('unexpected dispatch'))
    await expect(
      callAgentLaunch(client, launch, { target: { kind: 'existing', worktree: 'id:repo-1::/w' } }, [
        AGENT_LAUNCH_RUNTIME_CAPABILITY,
        AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY
      ])
    ).rejects.toMatchObject({
      code: 'incompatible_runtime',
      data: { requestSent: false, effectsApplied: false }
    })
    expect(dispatch).not.toHaveBeenCalled()
  })
})
