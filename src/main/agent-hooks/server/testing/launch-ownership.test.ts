import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import { retainHookRootContext } from '#shared/agent-hook-listener/pane-provider-session'
import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import {
  heldLaunchToken,
  recordFreshLaunch,
  retireLaunch,
  type PtyLaunchFacts
} from '../../../runtime/terminal/launch/launch-evidence'
import { AgentHookServer } from '../agent-hook-server'
import { buildBody, PANE, postHookEvent } from './server.test-fixtures'

it('a child without a session keeps the root launch with the root ID', () => {
  const root: AgentHookEventPayload = {
    paneKey: PANE,
    connectionId: null,
    payload: { agentType: 'copilot', state: 'working', prompt: 'p' },
    providerSession: { key: 'session_id', id: 'old' },
    launchToken: 'A'
  }
  const child = { ...root, providerSession: undefined, toolAgentId: 'tool', launchToken: 'B' }
  const retained = retainHookRootContext(child, root, true, true, undefined)
  expect(retained.providerSession).toEqual(root.providerSession)
  expect(retained.launchToken).toBe('A')
})

it('a remote Pi model change cannot relabel the current conversation with a different launch', () => {
  const server = new AgentHookServer()
  const post = {
    paneKey: PANE,
    worktreeId: 'wt',
    source: 'pi',
    payload: { agentType: 'pi', state: 'working', prompt: 'p' }
  }
  try {
    server.ingestRemote(
      {
        ...post,
        launchToken: 'A',
        providerSession: { key: 'session_id', id: 'old', transcriptPath: '/logs/a.jsonl' }
      },
      'ssh'
    )
    server.ingestRemote(
      {
        ...post,
        launchToken: 'B',
        hookEventName: 'model_select',
        restatesClientRow: true,
        payload: { ...post.payload, model: 'sonnet' }
      },
      'ssh'
    )
    expect(server.getStatusSnapshot()[0]).toMatchObject({
      model: 'sonnet',
      providerSession: { id: 'old' },
      launchToken: 'A'
    })
  } finally {
    server.stop()
  }
})

it.each([null, 'ssh', 'wsl:Ubuntu'])(
  'keeps the first launch token after restart without reviving authority and blocks old stop/replay (%s)',
  async (connectionId) => {
    const server = new AgentHookServer()
    const oldId = '11111111-1111-4111-8111-111111111111'
    const newId = 'aaaaaaaa-1111-4111-8111-111111111111'
    const sendLive = async (
      hookEventName: string,
      launchToken: string,
      sessionId: string,
      state: 'working' | 'done',
      prompt: string
    ) => {
      if (connectionId) {
        server.ingestRemote(
          {
            paneKey: PANE,
            worktreeId: 'wt-1',
            source: 'claude',
            hookEventName,
            launchToken,
            providerSession: { key: 'session_id', id: sessionId },
            payload: { agentType: 'claude', state, prompt }
          },
          connectionId
        )
        return
      }
      await postHookEvent(
        server,
        buildBody(
          {
            hook_event_name: hookEventName,
            session_id: sessionId,
            ...(state === 'done' ? { last_assistant_message: prompt } : { prompt })
          },
          { launchToken }
        )
      )
    }
    const sendOldReplay = () => {
      server.ingestRemote(
        {
          paneKey: PANE,
          worktreeId: 'wt-1',
          source: 'claude',
          hookEventName: 'UserPromptSubmit',
          launchToken: 'A',
          isReplay: true,
          providerSession: { key: 'session_id', id: oldId },
          payload: { agentType: 'claude', state: 'working', prompt: 'stale replay' }
        },
        connectionId
      )
    }
    try {
      if (!connectionId) {
        await server.start({ env: 'production' })
      }
      await sendLive('UserPromptSubmit', 'A', oldId, 'working', 'old')
      server.retirePaneAuthority(PANE)

      await sendLive('Stop', 'A', oldId, 'done', 'late stop')
      sendOldReplay()
      expect(server.getStatusSnapshot()).toEqual([])

      await sendLive('UserPromptSubmit', 'B', newId, 'working', 'first')
      const expectedRow = expect.objectContaining({
        paneKey: PANE,
        state: 'working',
        prompt: 'first',
        providerSession: { key: 'session_id', id: newId },
        launchToken: 'B'
      })
      expect(server.getStatusSnapshot()).toEqual([expectedRow])
      expect(
        server.attestCompatibilityAuthority({
          paneKey: PANE,
          connectionId,
          terminalProvenance: 'current_runtime',
          launchTokenHash: createHash('sha256').update('B').digest('hex')
        })
      ).toBeNull()
      expect(
        server.attestCompatibilityAuthority({
          paneKey: PANE,
          connectionId,
          terminalProvenance: 'current_runtime',
          launchTokenHash: createHash('sha256').update('A').digest('hex')
        })
      ).toBeNull()

      await sendLive('Stop', 'A', oldId, 'done', 'late stop after B')
      sendOldReplay()
      expect(server.getStatusSnapshot()).toEqual([expectedRow])
    } finally {
      server.stop()
    }
  }
)

const OLD_SESSION = '11111111-1111-4111-8111-111111111111'
const NEW_SESSION = 'aaaaaaaa-1111-4111-8111-111111111111'
const ROW_B = expect.objectContaining({
  paneKey: PANE,
  launchToken: 'B',
  prompt: 'B prompt',
  providerSession: { key: 'session_id', id: NEW_SESSION }
})

function createGateHarness() {
  const server = new AgentHookServer()
  const pty: PtyLaunchFacts = { incarnationId: 'inc-1' }
  server.setTerminalPaneLifecycle({
    ownsProcess: () => false,
    isStopping: () => false,
    isReversibleStop: () => false,
    isPlaced: () => true,
    heldLaunchToken: (paneKey) => (paneKey === PANE ? heldLaunchToken(pty) : undefined)
  })
  const startLaunch = (token: string, agent: 'claude' | 'opencode' | 'mimo-code' = 'claude') => {
    recordFreshLaunch(pty, { agent, token, config: { agentArgs: '', agentEnv: {} } })
  }
  const send = (
    hookEventName: string,
    launchToken: string | undefined,
    sessionId: string,
    prompt: string,
    opts: {
      source?: 'claude' | 'opencode' | 'mimo-code'
      state?: 'working' | 'done'
      hasExplicitPrompt?: boolean
      sessionBoundary?: boolean
    } = {}
  ) => {
    const source = opts.source ?? 'claude'
    const state =
      opts.state ?? (hookEventName === 'Stop' || opts.sessionBoundary ? 'done' : 'working')
    server.ingestRemote(
      {
        paneKey: PANE,
        worktreeId: 'wt-1',
        source,
        hookEventName,
        ...(launchToken !== undefined ? { launchToken } : {}),
        ...(opts.hasExplicitPrompt ? { hasExplicitPrompt: true } : {}),
        providerSession: { key: 'session_id', id: sessionId },
        payload: {
          agentType: source,
          state,
          prompt,
          ...(opts.sessionBoundary ? { sessionBoundary: true } : {})
        }
      },
      'ssh'
    )
  }
  return { server, startLaunch, quitLaunch: () => retireLaunch(pty), send }
}

it('refuses a late report from A after A ends, B starts, B prompts, restore', () => {
  const { server, startLaunch, send } = createGateHarness()
  try {
    server.retirePaneAuthority(PANE)
    startLaunch('B')
    send('UserPromptSubmit', 'B', NEW_SESSION, 'B prompt')
    server.restorePaneAuthority(PANE)
    send('Stop', 'A', OLD_SESSION, 'A late')
    expect(server.getStatusSnapshot()).toEqual([ROW_B])
  } finally {
    server.stop()
  }
})

it.each(['local', 'ssh'] as const)(
  'refuses a late report from A when restore happens before B prompts (%s)',
  async (transport) => {
    const { server, startLaunch, send } = createGateHarness()
    try {
      if (transport === 'local') {
        await server.start({ env: 'production' })
      }
      server.retirePaneAuthority(PANE)
      startLaunch('B')
      server.restorePaneAuthority(PANE)
      if (transport === 'local') {
        await postHookEvent(
          server,
          buildBody(
            { hook_event_name: 'UserPromptSubmit', session_id: NEW_SESSION, prompt: 'B prompt' },
            { launchToken: 'B' }
          )
        )
        await postHookEvent(
          server,
          buildBody(
            { hook_event_name: 'Stop', session_id: OLD_SESSION, last_assistant_message: 'A late' },
            { launchToken: 'A' }
          )
        )
      } else {
        send('UserPromptSubmit', 'B', NEW_SESSION, 'B prompt')
        send('Stop', 'A', OLD_SESSION, 'A late')
      }
      expect(server.getStatusSnapshot()).toEqual([ROW_B])
    } finally {
      server.stop()
    }
  }
)

it('refuses a late SessionStart from A after B prompts and restore', () => {
  const { server, startLaunch, send } = createGateHarness()
  try {
    server.retirePaneAuthority(PANE)
    startLaunch('B')
    send('UserPromptSubmit', 'B', NEW_SESSION, 'B prompt')
    server.restorePaneAuthority(PANE)
    send('SessionStart', 'A', OLD_SESSION, '', { sessionBoundary: true })
    expect(server.getStatusSnapshot()).toEqual([ROW_B])
  } finally {
    server.stop()
  }
})

it('refuses a late report from A after B prompts, late window retirement, and restore', () => {
  const { server, startLaunch, send } = createGateHarness()
  try {
    startLaunch('B')
    send('UserPromptSubmit', 'B', NEW_SESSION, 'B prompt')
    server.retirePaneAuthority(PANE)
    server.restorePaneAuthority(PANE)
    send('UserPromptSubmit', 'A', OLD_SESSION, 'A late')
    expect(server.getStatusSnapshot()).toEqual([])
  } finally {
    server.stop()
  }
})

it('accepts B after a late prompt from A reopened the retired pane before B started', () => {
  const { server, startLaunch, send } = createGateHarness()
  try {
    server.retirePaneAuthority(PANE)
    send('UserPromptSubmit', 'A', OLD_SESSION, 'A late prompt')
    startLaunch('B')
    server.restorePaneAuthority(PANE)
    send('UserPromptSubmit', 'B', NEW_SESSION, 'B prompt')
    expect(server.getStatusSnapshot()).toEqual([ROW_B])
  } finally {
    server.stop()
  }
})

it('accepts an agent typed by hand after B quits even when it inherits B token', () => {
  const { server, startLaunch, quitLaunch, send } = createGateHarness()
  try {
    startLaunch('B')
    send('UserPromptSubmit', 'B', NEW_SESSION, 'B prompt')
    quitLaunch()
    send('UserPromptSubmit', 'B', 'bbbbbbbb-1111-4111-8111-111111111111', 'typed by hand')
    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        paneKey: PANE,
        prompt: 'typed by hand',
        providerSession: { key: 'session_id', id: 'bbbbbbbb-1111-4111-8111-111111111111' }
      })
    ])
  } finally {
    server.stop()
  }
})

it('accepts a report without a token even when a launch is held', () => {
  const { server, startLaunch, send } = createGateHarness()
  try {
    startLaunch('B')
    send('UserPromptSubmit', undefined, 'cccccccc-1111-4111-8111-111111111111', 'tokenless prompt')
    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        paneKey: PANE,
        prompt: 'tokenless prompt',
        providerSession: { key: 'session_id', id: 'cccccccc-1111-4111-8111-111111111111' }
      })
    ])
  } finally {
    server.stop()
  }
})

it.each(['opencode', 'mimo-code'] as const)(
  'keeps accepting %s reports that carry an older shared-server token while another launch is held',
  (source) => {
    const { server, startLaunch, send } = createGateHarness()
    try {
      startLaunch('B', source)
      send('MessagePart', 'A', 'shared-server-session', `${source} prompt`, {
        source,
        hasExplicitPrompt: true
      })
      expect(server.getStatusSnapshot()).toEqual([
        expect.objectContaining({
          paneKey: PANE,
          agentType: source,
          prompt: `${source} prompt`,
          providerSession: { key: 'session_id', id: 'shared-server-session' }
        })
      ])
    } finally {
      server.stop()
    }
  }
)
