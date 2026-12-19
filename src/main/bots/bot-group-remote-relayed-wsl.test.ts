import { describe, expect, it, vi } from 'vitest'
import type { BotGroupRemoteMember } from '../../shared/bots/bot-group'
import { BotFailureError } from '../../shared/bots/bot-failure-copy'
import { toRelayedWslHostEnvironmentId } from '../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { checkRemoteComputers } from './bot-group-remote'
import { RemoteComputerRefusal } from './bot-group-remote-refusal'
import type { BotGroupRuntime } from './bot-group-runtime'

const RELAYED = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: 'paired-env',
  hostEnvironmentId: 'wsl:ubuntu22.04'
})

function groups() {
  const runtime = {
    resolveOrchestrationWorkerServer: vi.fn(async () => {
      throw new Error('Unknown environment')
    }),
    callOrchestrationWorkerServer: vi.fn()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: checkRemoteComputers reads only runtime and, with a groupId, store.get; this stub has both.
  return { runtime, groups: { runtime, store: { get: vi.fn() } } as unknown as BotGroupRuntime }
}

function remoteBot(environmentId: string): Omit<BotGroupRemoteMember, 'computer' | 'joinedAfter'> {
  return {
    environmentId,
    botId: 'bot-dora',
    chatSessionId: 'chat-dora',
    name: 'Dora',
    avatar: 'robot',
    agent: 'claude'
  }
}

async function refusalOf(work: Promise<unknown>): Promise<unknown> {
  return work.then(
    () => null,
    (error: unknown) => error
  )
}

describe('group members on a paired computer’s WSL host', () => {
  it('refuses with its own reason before dialing anything', async () => {
    const { runtime, groups: subject } = groups()
    const refusal = await refusalOf(
      checkRemoteComputers(subject, { remoteBots: [remoteBot(RELAYED)] })
    )

    expect(refusal).toBeInstanceOf(BotFailureError)
    if (!(refusal instanceof BotFailureError)) {
      return
    }
    expect(refusal.data.botFailure).toEqual({ code: 'groupRelayedWslHost' })
    expect(refusal.message).not.toContain('Unknown environment')
    // Nothing resolves or calls the host, so no WSL distro or paired computer is woken.
    expect(runtime.resolveOrchestrationWorkerServer).not.toHaveBeenCalled()
    expect(runtime.callOrchestrationWorkerServer).not.toHaveBeenCalled()
  })

  it('still resolves a directly paired computer', async () => {
    const { runtime, groups: subject } = groups()
    const refusal = await refusalOf(
      checkRemoteComputers(subject, { remoteBots: [remoteBot('paired-env')] })
    )

    expect(refusal).toBeInstanceOf(RemoteComputerRefusal)
    expect(runtime.resolveOrchestrationWorkerServer).toHaveBeenCalledWith('paired-env')
  })
})
