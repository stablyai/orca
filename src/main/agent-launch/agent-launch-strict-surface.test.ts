// Chat availability can change between preflight and workspace creation. Never redirect a strict prompt.
import { describe, expect, it, vi } from 'vitest'
import { AGENT_LAUNCH_SURFACE_UNAVAILABLE_CODE } from '#shared/agent-launch/contracts/agent-launch-surface'
import type { StructuredAgentCreateSupportReply } from '#shared/agent-session/lifecycle/operations/structured-agent-create-support-reply'
import type { RuntimeKey } from '../runtime/construction/runtime-key'
import { executeAgentLaunch } from './agent-launch-executor'
import { decideAgentLaunchMode, resolveAgentLaunchModeOnHost } from './agent-launch-mode'
import { AgentLaunchStructuredSessionRefusedError } from './agent-launch-surface-factories'

function makeRuntime(getSupport: () => Promise<StructuredAgentCreateSupportReply>) {
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: created workspaces only use this identity as a map key.
    ...({} as RuntimeKey),
    getStructuredAgentSessionCreateSupport: async () => getSupport(),
    requireStore: () => ({
      getSettings: () => ({ agentDefaultSurface: 'terminal' as const })
    })
  }
}

describe('strict chat-only agent launch (--surface chat --no-fallback)', () => {
  it('keeps an unknown host from switching a strict chat to a terminal', async () => {
    const basePlacement = { agent: 'codex', workspaceKind: 'git-worktree' as const }
    const nonStrictPreflight = decideAgentLaunchMode({
      placement: basePlacement,
      settings: { agentDefaultSurface: 'terminal' },
      surface: 'chat'
    })
    const nonStrictUnknown = await resolveAgentLaunchModeOnHost(
      makeRuntime(async () => {
        throw new Error('probe failed')
      }),
      nonStrictPreflight,
      { worktreeId: 'repo-1::/w' },
      'codex',
      undefined,
      { phase: 'before-effects', agent: 'codex' }
    )
    expect(nonStrictUnknown).toMatchObject({
      mode: 'terminal',
      reason: 'structured_support_unknown'
    })

    const strictPreflight = decideAgentLaunchMode({
      placement: basePlacement,
      settings: { agentDefaultSurface: 'terminal' },
      surface: 'chat',
      noFallback: true
    })
    await expect(
      resolveAgentLaunchModeOnHost(
        makeRuntime(async () => {
          throw new Error('probe failed')
        }),
        strictPreflight,
        { worktreeId: 'repo-1::/w' },
        'codex',
        undefined,
        { phase: 'before-effects', agent: 'codex', noFallback: true }
      )
    ).rejects.toMatchObject({
      code: AGENT_LAUNCH_SURFACE_UNAVAILABLE_CODE,
      reason: 'structured_support_unknown',
      data: { reason: 'structured_support_unknown', phase: 'before-effects', noFallback: true }
    })
  })
  it('does not forward the prompt to a terminal when the new worktree cannot host a chat', async () => {
    const createTerminalAgent = vi.fn()
    const deliverTerminalPrompt = vi.fn()
    const createRecoveryShell = vi.fn()
    await expect(
      executeAgentLaunch({
        runtime: makeRuntime(async () => ({ supported: false, reason: 'wsl' })),
        intent: {
          agent: 'codex',
          target: { kind: 'create-worktree', create: { repo: 'id:repo-1', name: 'strict-wt' } },
          prompt: { text: 'secret task', delivery: 'submit' },
          surface: 'chat',
          noFallback: true
        },
        surfaces: {
          createStructuredSession: vi.fn(),
          createTerminalAgent,
          deliverTerminalPrompt
        },
        workspaces: {
          createRecoveryShell,
          createWorktree: vi.fn(async () => ({
            worktreeId: 'repo-1::/strict-wt',
            workspacePath: '/tmp/strict-wt',
            startupTerminalHandle: undefined
          }))
        }
      })
    ).rejects.toMatchObject({
      code: AGENT_LAUNCH_SURFACE_UNAVAILABLE_CODE,
      reason: 'wsl_execution_runtime',
      data: {
        reason: 'wsl_execution_runtime',
        phase: 'created-workspace',
        noFallback: true,
        worktreeId: 'repo-1::/strict-wt'
      }
    })
    expect(createTerminalAgent).not.toHaveBeenCalled()
    expect(deliverTerminalPrompt).not.toHaveBeenCalled()
    expect(createRecoveryShell).not.toHaveBeenCalled()
  })
  it('does not start a terminal when a capable host refuses chat creation', async () => {
    const refusedTerminal = vi.fn()
    await expect(
      executeAgentLaunch({
        runtime: makeRuntime(async () => ({ supported: true })),
        intent: {
          agent: 'codex',
          target: { kind: 'existing', worktree: 'repo-1::/w' },
          prompt: { text: 'secret task', delivery: 'submit' },
          surface: 'chat',
          noFallback: true
        },
        surfaces: {
          createStructuredSession: vi.fn(async () => {
            throw new AgentLaunchStructuredSessionRefusedError(
              'structured_agent_session_unsupported',
              'host refused'
            )
          }),
          createTerminalAgent: refusedTerminal
        }
      })
    ).rejects.toMatchObject({
      code: AGENT_LAUNCH_SURFACE_UNAVAILABLE_CODE,
      reason: 'structured_unsupported_on_host',
      data: { reason: 'structured_unsupported_on_host', phase: 'surface-create', noFallback: true }
    })
    expect(refusedTerminal).not.toHaveBeenCalled()
  })
})
