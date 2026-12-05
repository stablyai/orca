import { describe, expect, it } from 'vitest'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { AgentLaunchSurfaceUnavailableError } from './agent-launch-surface-refusal'
import { resolveUnlaunchedIntent } from '../runtime/rpc/methods/agent-launch/agent-launch-intent-resolution'

describe('create-worktree explicit --surface chat preflight', () => {
  it('refuses before worktree creation when the repo host reports an unsupported CLI or SSH remote', async () => {
    let receivedPlace: unknown

    const runWithSupport = async (
      support:
        | {
            supported: false
            reason: 'chat-program'
            installation: {
              kind: 'too-old'
              agent: 'opencode'
              minimumVersion: string
              installedVersion: string
            }
          }
        | { supported: false; reason: 'remote' }
    ) => {
      receivedPlace = undefined
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test stub providing only the methods called by resolveUnlaunchedIntent for create-worktree.
      const runtime = {
        requireStore: () => ({ getSettings: () => ({ disabledTuiAgents: [] }) }),
        getStructuredAgentSessionCreateSupport: async (place: unknown) => {
          receivedPlace = place
          return support
        }
      } as unknown as OrcaRuntimeService

      return resolveUnlaunchedIntent(
        {
          agent: 'opencode',
          surface: 'chat',
          target: {
            kind: 'create-worktree',
            create: { repo: 'id:repo-1', repoHostId: 'ssh:box', name: 'feat-1' }
          }
        },
        runtime,
        null,
        { callerRendersStructured: true }
      )
    }

    await expect(
      runWithSupport({
        supported: false,
        reason: 'chat-program',
        installation: {
          kind: 'too-old',
          agent: 'opencode',
          minimumVersion: '1.18.31',
          installedVersion: '1.18.30'
        }
      })
    ).rejects.toBeInstanceOf(AgentLaunchSurfaceUnavailableError)
    expect(receivedPlace).toEqual({ repo: { selector: 'id:repo-1', hostId: 'ssh:box' } })

    await expect(runWithSupport({ supported: false, reason: 'remote' })).rejects.toBeInstanceOf(
      AgentLaunchSurfaceUnavailableError
    )
    expect(receivedPlace).toEqual({ repo: { selector: 'id:repo-1', hostId: 'ssh:box' } })
  })
})
