import { describe, expect, it, vi } from 'vitest'
import type { HostAgentSignInReport } from '../../shared/host-agent-sign-in-status'
import {
  createCloudWorkerServerPrep,
  type CloudWorkerServerPrepDeps
} from './cloud-worker-server-prep-install'

function report(state: 'signedIn' | 'signedOut' | 'unknown'): HostAgentSignInReport {
  return { checkedAt: 1, agents: [{ agent: 'claude', state }] }
}

function deps(overrides: Partial<CloudWorkerServerPrepDeps> = {}): CloudWorkerServerPrepDeps {
  return {
    isCloudWorkspace: async () => true,
    wake: vi.fn(async () => {}),
    readSignIn: vi.fn(async () => report('signedIn')),
    ...overrides
  }
}

const START = { environmentId: 'env-cloud', serverName: 'api sandbox abcd1234', agent: 'claude' }

describe('createCloudWorkerServerPrep', () => {
  it('leaves any other server alone', async () => {
    const d = deps({ isCloudWorkspace: async () => false })
    await createCloudWorkerServerPrep(d)(START)
    expect(d.wake).not.toHaveBeenCalled()
    expect(d.readSignIn).not.toHaveBeenCalled()
  })

  it('wakes a cloud workspace, then lets a signed-in agent start', async () => {
    const d = deps()
    await expect(createCloudWorkerServerPrep(d)(START)).resolves.toBeUndefined()
    expect(d.wake).toHaveBeenCalledWith('env-cloud')
    expect(d.readSignIn).toHaveBeenCalledWith('env-cloud')
  })

  it('refuses with nothing started when the workspace cannot be woken', async () => {
    const d = deps({
      wake: async () => {
        throw new Error('it is archived; restore it first')
      }
    })
    await expect(createCloudWorkerServerPrep(d)(START)).rejects.toMatchObject({
      code: 'cloud_workspace_asleep',
      message: expect.stringContaining('it is archived; restore it first'),
      data: { effectsApplied: false, server: 'api sandbox abcd1234' }
    })
    expect(d.readSignIn).not.toHaveBeenCalled()
  })

  it("refuses when the agent isn't signed in there, naming the agent and what to do", async () => {
    const d = deps({ readSignIn: async () => report('signedOut') })
    await expect(createCloudWorkerServerPrep(d)(START)).rejects.toMatchObject({
      code: 'cloud_agent_signed_out',
      message: expect.stringContaining('Sign in to Claude in that workspace'),
      data: { effectsApplied: false, agent: 'claude' }
    })
  })

  it('starts when sign-in cannot be told, or the agent has no sign-in check', async () => {
    await expect(
      createCloudWorkerServerPrep(deps({ readSignIn: async () => report('unknown') }))(START)
    ).resolves.toBeUndefined()
    await expect(
      createCloudWorkerServerPrep(
        deps({
          readSignIn: async () => {
            throw new Error('timed out')
          }
        })
      )(START)
    ).resolves.toBeUndefined()
    const d = deps()
    await createCloudWorkerServerPrep(d)({ ...START, agent: 'opencode' })
    expect(d.readSignIn).not.toHaveBeenCalled()
  })
})
