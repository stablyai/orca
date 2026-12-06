import { expect, it, vi } from 'vitest'
import {
  AGENT_LAUNCH_CHAT_OPTIONS_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_FAST_MODE_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_LOCAL_PRESENTATION_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_PROMPT_CARRY_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY
} from '../../shared/agent-launch/contracts/agent-launch-runtime-capability'
import { callAgentLaunch, readCliAgentLaunch } from './agent-launch-request'

const FULL_CAPABILITIES = [
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_CHAT_OPTIONS_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_FAST_MODE_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_PROMPT_CARRY_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_LOCAL_PRESENTATION_RUNTIME_CAPABILITY
]

it('maps --fast-mode on|off into both sessionOptions and chatOptions for supported agents', () => {
  const withModel = readCliAgentLaunch(
    new Map<string, string | boolean>([
      ['surface', 'chat'],
      ['model', 'opus'],
      ['effort', 'high'],
      ['fast-mode', 'off']
    ]),
    'claude',
    { createsWorktree: false }
  )
  expect(withModel.sessionOptions).toEqual({
    model: 'opus',
    effort: 'high',
    fastMode: 'false'
  })
  expect(withModel.chatOptions).toEqual({
    model: 'opus',
    effort: 'high',
    fastMode: 'false'
  })

  const withoutModel = readCliAgentLaunch(
    new Map<string, string | boolean>([
      ['surface', 'chat'],
      ['fast-mode', 'on']
    ]),
    'claude',
    { createsWorktree: false }
  )
  expect(withoutModel.sessionOptions).toEqual({ fastMode: 'true' })
  expect(withoutModel.chatOptions).toEqual({ fastMode: 'true' })

  const cursorWithFastMode = readCliAgentLaunch(
    new Map<string, string | boolean>([
      ['model', 'gpt-5.3-codex'],
      ['fast-mode', 'on']
    ]),
    'cursor',
    { createsWorktree: false }
  )
  expect(cursorWithFastMode.sessionOptions).toEqual({
    model: 'gpt-5.3-codex',
    fastMode: 'true'
  })
  expect(cursorWithFastMode.chatOptions).toEqual({
    model: 'gpt-5.3-codex',
    fastMode: 'true'
  })

  const omitted = readCliAgentLaunch(
    new Map<string, string | boolean>([['model', 'opus']]),
    'claude',
    { createsWorktree: false }
  )
  expect(omitted.sessionOptions).toEqual({ model: 'opus' })
  expect(omitted.chatOptions).toBeUndefined()
})

it('refuses --fast-mode for unsupported agents, invalid values, and hosts lacking launch fast mode', async () => {
  expect(() =>
    readCliAgentLaunch(new Map<string, string | boolean>([['fast-mode', 'on']]), 'codex', {
      createsWorktree: false
    })
  ).toThrow(/not supported for agent "codex"/)

  expect(() =>
    readCliAgentLaunch(new Map<string, string | boolean>([['fast-mode', 'maybe']]), 'claude', {
      createsWorktree: false
    })
  ).toThrow(/--fast-mode must be one of: on, off/)

  expect(() =>
    readCliAgentLaunch(new Map<string, string | boolean>([['fast-mode', true]]), 'claude', {
      createsWorktree: false
    })
  ).toThrow(/--fast-mode/)

  const call = vi.fn(async () => ({
    id: 'rpc-1',
    ok: true,
    result: {
      worktreeId: 'wt-1',
      receipt: { mode: 'structured', preferred: 'structured', reason: 'requested', detail: 'ok' },
      outcome: { kind: 'structured', sessionId: 's1', handle: 'structured-agent-session-s1' }
    }
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: callAgentLaunch reads only client.call
  const client = { call } as never
  const launch = readCliAgentLaunch(
    new Map<string, string | boolean>([['fast-mode', 'on']]),
    'claude',
    { createsWorktree: false }
  )

  await expect(
    callAgentLaunch(
      client,
      launch,
      { target: { kind: 'existing', worktree: 'id:wt-1' }, presentation: 'background' },
      FULL_CAPABILITIES.filter((cap) => cap !== AGENT_LAUNCH_FAST_MODE_RUNTIME_CAPABILITY)
    )
  ).rejects.toMatchObject({ code: 'incompatible_runtime' })
  expect(call).not.toHaveBeenCalled()
})
