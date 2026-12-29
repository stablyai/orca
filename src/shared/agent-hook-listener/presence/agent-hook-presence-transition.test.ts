import { describe, expect, it } from 'vitest'

import type { AgentHookEventPayload } from '../listener-event'
import {
  MAX_PRIOR_OWNER_SESSIONS,
  readAgentProcessPresence
} from '../../agent-status/process/agent-process-presence'
import { AGENT_STATUS_2A_CURRENT_PRODUCER_MODE } from '../../agent-status/transport/agent-status-legacy-adapter'
import {
  hasClaudePluginPermissionOrigin,
  withClaudeToolRequestId
} from '../claude-tool-request-identity'
import { admitLegacyAgentStatus, createHookListenerState } from '../listener-state'
import { normalizeHookPayload } from '../normalization/normalize-hook-payload'
import { previewHookPresence } from './agent-hook-presence-transition'

const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'
const OWNER_PROCESS = { pid: 4242, platform: 'darwin' as const, startTime: '1704067200123' }
const OTHER_PROCESS = { pid: 9999, platform: 'darwin' as const, startTime: '1704067299999' }

function claudeHook(args: {
  sessionId?: string
  process?: typeof OWNER_PROCESS
  agentPresence?: AgentHookEventPayload['agentPresence']
  continuesOwnerSession?: true
}): AgentHookEventPayload {
  return {
    paneKey: PANE_KEY,
    connectionId: null,
    payload: { agentType: 'claude', state: 'working', prompt: '' },
    ...(args.continuesOwnerSession ? { continuesOwnerSession: true as const } : {}),
    ...(args.sessionId ? { providerSession: { key: 'session_id', id: args.sessionId } } : {}),
    agentPresence: args.agentPresence ?? {
      agent: 'claude',
      process: args.process ?? OWNER_PROCESS,
      sessionOwner: true
    }
  }
}

describe('previewHookPresence owner session updates', () => {
  it('follows the relay owner session verdict on relayed process-bearing hooks', () => {
    const previous = previewHookPresence(
      { ...claudeHook({ sessionId: 'S1' }), connectionId: 'wsl:Ubuntu' },
      undefined
    ).transitioned!

    const nestedOverRelay = previewHookPresence(
      {
        ...claudeHook({
          sessionId: 'S-nested',
          agentPresence: {
            agent: 'claude',
            process: OWNER_PROCESS,
            session: 'S1',
            sessionOwner: true
          }
        }),
        connectionId: 'wsl:Ubuntu'
      },
      previous
    ).transitioned!
    expect(nestedOverRelay.agentPresence?.session).toBe('S1')

    const ownerSwitchOverRelay = previewHookPresence(
      {
        ...claudeHook({
          sessionId: 'S2',
          agentPresence: {
            agent: 'claude',
            process: OWNER_PROCESS,
            session: 'S2',
            sessionOwner: true
          }
        }),
        connectionId: 'wsl:Ubuntu'
      },
      previous
    ).transitioned!
    expect(ownerSwitchOverRelay.agentPresence?.session).toBe('S2')
  })

  it('advances a process-less Claude owner only when the continuation replaces the owner session', () => {
    const processless = (args: {
      sessionId?: string
      continuesOwnerSession?: true
      continuesFromSession?: string
      connectionId?: string | null
      agentPresence?: AgentHookEventPayload['agentPresence']
    }): AgentHookEventPayload => ({
      paneKey: PANE_KEY,
      connectionId: args.connectionId ?? null,
      payload: { agentType: 'claude', state: 'working', prompt: '' },
      ...(args.continuesOwnerSession ? { continuesOwnerSession: true as const } : {}),
      ...(args.continuesFromSession ? { continuesFromSession: args.continuesFromSession } : {}),
      ...(args.sessionId ? { providerSession: { key: 'session_id', id: args.sessionId } } : {}),
      ...(args.agentPresence ? { agentPresence: args.agentPresence } : {})
    })
    const previous = previewHookPresence(processless({ sessionId: 'S1' }), undefined).transitioned!
    expect(previous.agentPresence).toEqual({ agent: 'claude', session: 'S1' })

    const nonContinuation = previewHookPresence(
      processless({ sessionId: 'S-nested' }),
      previous
    ).transitioned!
    expect(nonContinuation.agentPresence).toEqual({ agent: 'claude', session: 'S1' })

    // A second Claude clearing its own non-owner session must not steal S1's ownership.
    const foreignClear = previewHookPresence(
      processless({ sessionId: 'S-nested-2', continuesOwnerSession: true }),
      nonContinuation
    ).transitioned!
    expect(foreignClear.agentPresence).toEqual({ agent: 'claude', session: 'S1' })
    expect(foreignClear).not.toHaveProperty('continuesOwnerSession')

    // Explicit continuesFromSession rejects a non-owner clear even when the last row showed S1.
    const foreignExplicitClear = previewHookPresence(
      processless({
        sessionId: 'S-nested-2',
        continuesOwnerSession: true,
        continuesFromSession: 'S-nested'
      }),
      previous
    ).transitioned!
    expect(foreignExplicitClear.agentPresence).toEqual({ agent: 'claude', session: 'S1' })
    expect(foreignExplicitClear).not.toHaveProperty('continuesFromSession')

    const continued = previewHookPresence(
      processless({ sessionId: 'S2', continuesOwnerSession: true, continuesFromSession: 'S1' }),
      previous
    ).transitioned!
    expect(continued.agentPresence).toEqual({
      agent: 'claude',
      session: 'S2',
      priorSessions: ['S1']
    })
    expect(continued).not.toHaveProperty('continuesOwnerSession')
    expect(continued).not.toHaveProperty('continuesFromSession')

    const relayBase = previewHookPresence(
      processless({ sessionId: 'S1', connectionId: 'wsl:Ubuntu' }),
      undefined
    ).transitioned!
    const relayRestartedNested = previewHookPresence(
      processless({
        sessionId: 'S-nested',
        connectionId: 'wsl:Ubuntu',
        agentPresence: { agent: 'claude', session: 'S-nested' }
      }),
      relayBase
    ).transitioned!
    expect(relayRestartedNested.agentPresence).toEqual({ agent: 'claude', session: 'S1' })

    const relayForeignClear = previewHookPresence(
      processless({
        sessionId: 'S-nested-2',
        connectionId: 'wsl:Ubuntu',
        continuesOwnerSession: true,
        continuesFromSession: 'S-nested',
        agentPresence: { agent: 'claude', session: 'S-nested-2' }
      }),
      relayRestartedNested
    ).transitioned!
    expect(relayForeignClear.agentPresence).toEqual({ agent: 'claude', session: 'S1' })

    const relayContinued = previewHookPresence(
      processless({
        sessionId: 'S2',
        connectionId: 'wsl:Ubuntu',
        continuesOwnerSession: true,
        continuesFromSession: 'S1',
        agentPresence: { agent: 'claude', session: 'S2' }
      }),
      relayBase
    ).transitioned!
    expect(relayContinued.agentPresence).toEqual({
      agent: 'claude',
      session: 'S2',
      priorSessions: ['S1']
    })
    expect(relayContinued).not.toHaveProperty('continuesOwnerSession')
    expect(relayContinued).not.toHaveProperty('continuesFromSession')

    // An owner without a recorded session never matches an unknown replacedSession via undefined === undefined.
    const unsessionedOwner = previewHookPresence(processless({}), undefined).transitioned!
    expect(unsessionedOwner.agentPresence).toEqual({ agent: 'claude' })
    const clearOverUnsessioned = previewHookPresence(
      processless({ sessionId: 'SB2', continuesOwnerSession: true }),
      unsessionedOwner
    ).transitioned!
    expect(clearOverUnsessioned.agentPresence).toEqual({ agent: 'claude' })
  })

  it('does not let another process overwrite the owning Claude session', () => {
    const previous = previewHookPresence(
      claudeHook({ sessionId: 'session-1' }),
      undefined
    ).transitioned!

    const next = previewHookPresence(
      claudeHook({ sessionId: 'session-2', process: OTHER_PROCESS }),
      previous
    ).transitioned!

    expect(next.agentPresence?.process).toEqual(OWNER_PROCESS)
    expect(next.agentPresence?.session).toBe('session-1')
  })

  it.each([
    { agent: 'antigravity' as const, key: 'conversation_id' as const },
    { agent: 'hermes' as const, key: 'session_id' as const }
  ])('keeps the admitted root session for scoped-session agent $agent', ({ agent, key }) => {
    const previous: AgentHookEventPayload = {
      paneKey: PANE_KEY,
      connectionId: null,
      payload: { agentType: agent, state: 'working', prompt: '' },
      providerSession: { key, id: 'session-1' },
      agentPresence: {
        agent,
        process: OWNER_PROCESS,
        session: 'session-1',
        sessionOwner: true
      }
    }
    const incoming: AgentHookEventPayload = {
      paneKey: PANE_KEY,
      connectionId: null,
      payload: { agentType: agent, state: 'working', prompt: '' },
      providerSession: { key, id: 'session-2' },
      agentPresence: {
        agent,
        process: OWNER_PROCESS,
        sessionOwner: true
      }
    }

    const next = previewHookPresence(incoming, previous).transitioned!

    expect(next.agentPresence?.session).toBe('session-1')
  })

  it('rotates process-less priorSessions on main-session return and strips untrusted claims (#78008)', () => {
    const base: AgentHookEventPayload = {
      paneKey: PANE_KEY,
      connectionId: null,
      payload: { agentType: 'claude', state: 'working', prompt: '' },
      providerSession: { key: 'session_id', id: 'S1' },
      agentPresence: { agent: 'claude', session: 'S1', priorSessions: ['S-forged'] }
    }
    const initial = previewHookPresence(base, undefined).transitioned!
    expect(initial.agentPresence).toEqual({ agent: 'claude', session: 'S1' })

    const cleared = previewHookPresence(
      {
        paneKey: PANE_KEY,
        connectionId: null,
        payload: { agentType: 'claude', state: 'done', prompt: '', sessionBoundary: true },
        providerSession: { key: 'session_id', id: 'S2' },
        continuesOwnerSession: true,
        continuesFromSession: 'S1'
      },
      initial
    ).transitioned!
    expect(cleared.agentPresence).toEqual({
      agent: 'claude',
      session: 'S2',
      priorSessions: ['S1']
    })

    for (const ignored of [
      {},
      { hookEventName: '   ' },
      { hookEventName: 'SubagentStart' },
      { hookEventName: 'SubagentStop' },
      { hookEventName: 'TeammateIdle' },
      { hookEventName: 'SessionEnd' },
      { hookEventName: 'PreToolUse', toolAgentId: 'agent-1' },
      { hookEventName: 'PreToolUse', teammateName: 'worker-1' },
      { hookEventName: 'PreToolUse', toolUseId: 'toolu_plugin_example' },
      { hookEventName: 'PermissionRequest', pluginOriginToolRequest: true as const }
    ]) {
      const unchanged = previewHookPresence(
        {
          paneKey: PANE_KEY,
          connectionId: null,
          payload: { agentType: 'claude', state: 'working', prompt: '' },
          providerSession: { key: 'session_id', id: 'S1' },
          ...ignored
        },
        cleared
      ).transitioned!
      expect(unchanged.agentPresence).toEqual({
        agent: 'claude',
        session: 'S2',
        priorSessions: ['S1']
      })
    }

    const returnedPreview = previewHookPresence(
      {
        paneKey: PANE_KEY,
        connectionId: null,
        hookEventName: 'PermissionRequest',
        payload: { agentType: 'claude', state: 'waiting', prompt: '' },
        providerSession: { key: 'session_id', id: 'S1' }
      },
      cleared
    )
    expect(returnedPreview.owner).toEqual({
      agent: 'claude',
      session: 'S1',
      priorSessions: ['S2']
    })
    expect(returnedPreview.transitioned?.agentPresence).toEqual({
      agent: 'claude',
      session: 'S1',
      priorSessions: ['S2']
    })

    // A restarted relay carrying an unproved fallback process rotates back without adopting it.
    const relayCleared = previewHookPresence(
      {
        paneKey: PANE_KEY,
        connectionId: 'wsl:Ubuntu',
        payload: { agentType: 'claude', state: 'done', prompt: '', sessionBoundary: true },
        providerSession: { key: 'session_id', id: 'S2' },
        continuesOwnerSession: true,
        continuesFromSession: 'S1'
      },
      previewHookPresence(
        {
          paneKey: PANE_KEY,
          connectionId: 'wsl:Ubuntu',
          payload: { agentType: 'claude', state: 'working', prompt: '' },
          providerSession: { key: 'session_id', id: 'S1' }
        },
        undefined
      ).transitioned
    ).transitioned!
    const relayFallbackReturn = previewHookPresence(
      {
        paneKey: PANE_KEY,
        connectionId: 'wsl:Ubuntu',
        hookEventName: 'PreToolUse',
        payload: { agentType: 'claude', state: 'working', prompt: '' },
        providerSession: { key: 'session_id', id: 'S1' },
        agentPresence: { agent: 'claude', process: OTHER_PROCESS, fallback: true }
      },
      relayCleared
    ).transitioned!
    expect(relayFallbackReturn.agentPresence).toEqual({
      agent: 'claude',
      session: 'S1',
      priorSessions: ['S2']
    })
    const relayProvenProcessReturn = previewHookPresence(
      {
        paneKey: PANE_KEY,
        connectionId: 'wsl:Ubuntu',
        hookEventName: 'PreToolUse',
        payload: { agentType: 'claude', state: 'working', prompt: '' },
        providerSession: { key: 'session_id', id: 'S1' },
        agentPresence: { agent: 'claude', process: OTHER_PROCESS }
      },
      relayCleared
    ).transitioned!
    expect(relayProvenProcessReturn.agentPresence).toEqual({
      agent: 'claude',
      session: 'S2',
      priorSessions: ['S1']
    })

    // A stale continuesFromSession naming a prior session must not let a nested Claude clear steal ownership.
    const stalePriorClear = previewHookPresence(
      {
        paneKey: PANE_KEY,
        connectionId: null,
        payload: { agentType: 'claude', state: 'done', prompt: '', sessionBoundary: true },
        providerSession: { key: 'session_id', id: 'SN2' },
        continuesOwnerSession: true,
        continuesFromSession: 'S2'
      },
      returnedPreview.transitioned
    ).transitioned!
    expect(stalePriorClear.agentPresence).toEqual({
      agent: 'claude',
      session: 'S1',
      priorSessions: ['S2']
    })

    const clearedAgain = previewHookPresence(
      {
        paneKey: PANE_KEY,
        connectionId: null,
        payload: { agentType: 'claude', state: 'done', prompt: '', sessionBoundary: true },
        providerSession: { key: 'session_id', id: 'S3' },
        continuesOwnerSession: true,
        continuesFromSession: 'S1'
      },
      returnedPreview.transitioned
    ).transitioned!
    expect(clearedAgain.agentPresence).toEqual({
      agent: 'claude',
      session: 'S3',
      priorSessions: ['S1', 'S2']
    })

    expect(
      readAgentProcessPresence({ agent: 'claude', session: 'S2', priorSessions: ['S1'] })
    ).toEqual({ agent: 'claude', session: 'S2' })
    const many = Array.from({ length: MAX_PRIOR_OWNER_SESSIONS + 5 }, (_, i) => `P${i}`)
    const hydrated = readAgentProcessPresence(
      {
        agent: 'claude',
        session: 'S-cur',
        priorSessions: ['', '   ', 'S-cur', 'P0', 'x'.repeat(257), ...many]
      },
      { allowPriorSessions: true }
    )
    expect(hydrated?.priorSessions).toEqual(many.slice(0, MAX_PRIOR_OWNER_SESSIONS))
    expect(
      readAgentProcessPresence(
        { agent: 'claude', session: 'S2', ended: true, priorSessions: ['S1'] },
        { allowPriorSessions: true }
      )
    ).not.toHaveProperty('priorSessions')
    expect(
      readAgentProcessPresence(
        { agent: 'claude', session: 'S2', process: OWNER_PROCESS, priorSessions: ['S1'] },
        { allowPriorSessions: true }
      )
    ).not.toHaveProperty('priorSessions')
    expect(
      readAgentProcessPresence(
        { agent: 'hermes', session: 'S2', priorSessions: ['S1'] },
        { allowPriorSessions: true }
      )
    ).not.toHaveProperty('priorSessions')
    expect(
      readAgentProcessPresence(
        { agent: 'antigravity', session: 'S2', priorSessions: ['S1'] },
        { allowPriorSessions: true }
      )
    ).not.toHaveProperty('priorSessions')
  })

  it('rejects ambiguous, single-plugin, and ended-plugin PermissionRequests omitting tool_use_id while allowing unobserved lead requests (#78008)', () => {
    const state = createHookListenerState()
    const ambigInput = { command: 'echo ambig' }
    const singlePluginInput = { command: 'echo single' }
    const endedPluginInput = { command: 'echo ended' }
    const unseenLeadInput = { command: 'echo unseen' }
    const leadOnlyInput = { command: 'echo lead-only' }

    // Seed ambiguous pair (plugin + lead), a single open plugin call, a lead-only call, and an ended plugin call.
    withClaudeToolRequestId(state, PANE_KEY, 'PreToolUse', {
      session_id: 'S1',
      tool_name: 'Bash',
      tool_input: endedPluginInput,
      tool_use_id: 'toolu_plugin_ended'
    })
    withClaudeToolRequestId(state, PANE_KEY, 'Stop', { session_id: 'S1' })
    withClaudeToolRequestId(state, PANE_KEY, 'PreToolUse', {
      session_id: 'S1',
      tool_name: 'Bash',
      tool_input: ambigInput,
      tool_use_id: 'toolu_plugin_ambig'
    })
    withClaudeToolRequestId(state, PANE_KEY, 'PreToolUse', {
      session_id: 'S1',
      tool_name: 'Bash',
      tool_input: ambigInput,
      tool_use_id: 'toolu_lead_ambig'
    })
    withClaudeToolRequestId(state, PANE_KEY, 'PreToolUse', {
      session_id: 'S1',
      tool_name: 'Bash',
      tool_input: singlePluginInput,
      tool_use_id: 'toolu_plugin_single'
    })
    withClaudeToolRequestId(state, PANE_KEY, 'PreToolUse', {
      session_id: 'S1',
      tool_name: 'Bash',
      tool_input: leadOnlyInput,
      tool_use_id: 'toolu_lead_only'
    })

    // Active nested Codex row under process-less Claude owner S2 with S1 in priorSessions.
    admitLegacyAgentStatus(
      state,
      'main-status-update',
      {
        paneKey: PANE_KEY,
        worktreeId: 'wt-1',
        connectionId: null,
        agentPresence: { agent: 'claude', session: 'S2', priorSessions: ['S1'] },
        providerSession: { key: 'session_id', id: 'codex-1' },
        hostEvidenceObservedAt: Date.now(),
        payload: { agentType: 'codex', state: 'working', prompt: 'nested' }
      },
      AGENT_STATUS_2A_CURRENT_PRODUCER_MODE
    )

    const normalizePermission = (tool_input: Record<string, unknown>) =>
      normalizeHookPayload(
        state,
        'claude',
        {
          env: 'production',
          paneKey: PANE_KEY,
          tabId: 'tab-1',
          worktreeId: 'wt-1',
          payload: {
            hook_event_name: 'PermissionRequest',
            session_id: 'S1',
            tool_name: 'Bash',
            tool_input
          }
        },
        'production'
      )

    expect(normalizePermission(endedPluginInput)).toBeNull()
    expect(normalizePermission(ambigInput)).toBeNull()
    expect(normalizePermission(singlePluginInput)).toBeNull()
    expect(normalizePermission(leadOnlyInput)?.toolUseId).toBe('toolu_lead_only')
    expect(normalizePermission(unseenLeadInput)?.payload.state).toBe('waiting')
  })

  it('scopes ended plugin-origin PermissionRequest matches to the Claude session (#78008)', () => {
    const state = createHookListenerState()
    const pwdInput = { command: 'pwd' }
    withClaudeToolRequestId(state, PANE_KEY, 'PreToolUse', {
      session_id: 'S2',
      tool_name: 'Bash',
      tool_input: pwdInput,
      tool_use_id: 'toolu_plugin_s2_pwd'
    })
    withClaudeToolRequestId(state, PANE_KEY, 'Stop', { session_id: 'S2' })

    const s2LatePayload = {
      hook_event_name: 'PermissionRequest',
      session_id: 'S2',
      tool_name: 'Bash',
      tool_input: pwdInput
    }
    const s1ReturnPayload = {
      hook_event_name: 'PermissionRequest',
      session_id: 'S1',
      tool_name: 'Bash',
      tool_input: pwdInput
    }
    expect(
      hasClaudePluginPermissionOrigin(state, PANE_KEY, 'PermissionRequest', s2LatePayload)
    ).toBe(true)
    expect(
      hasClaudePluginPermissionOrigin(state, PANE_KEY, 'PermissionRequest', s1ReturnPayload)
    ).toBe(false)

    // Active nested Codex under process-less Claude owner S2 with S1 in priorSessions.
    admitLegacyAgentStatus(
      state,
      'main-status-update',
      {
        paneKey: PANE_KEY,
        worktreeId: 'wt-1',
        connectionId: null,
        agentPresence: { agent: 'claude', session: 'S2', priorSessions: ['S1'] },
        providerSession: { key: 'session_id', id: 'codex-1' },
        hostEvidenceObservedAt: Date.now(),
        payload: { agentType: 'codex', state: 'working', prompt: 'nested' }
      },
      AGENT_STATUS_2A_CURRENT_PRODUCER_MODE
    )

    const normalize = (payload: Record<string, unknown>) =>
      normalizeHookPayload(
        state,
        'claude',
        { env: 'production', paneKey: PANE_KEY, tabId: 'tab-1', worktreeId: 'wt-1', payload },
        'production'
      )

    expect(normalize(s2LatePayload)?.pluginOriginToolRequest).toBe(true)
    const returned = normalize(s1ReturnPayload)
    expect(returned).toMatchObject({
      providerSession: { id: 'S1' },
      payload: { state: 'waiting' }
    })
    expect(returned?.pluginOriginToolRequest).toBeUndefined()

    // With S1 owning and S2 in priorSessions, the late S2 plugin request is rejected.
    admitLegacyAgentStatus(
      state,
      'main-status-update',
      {
        paneKey: PANE_KEY,
        worktreeId: 'wt-1',
        connectionId: null,
        agentPresence: { agent: 'claude', session: 'S1', priorSessions: ['S2'] },
        providerSession: { key: 'session_id', id: 'codex-1' },
        hostEvidenceObservedAt: Date.now(),
        payload: { agentType: 'codex', state: 'working', prompt: 'nested' }
      },
      AGENT_STATUS_2A_CURRENT_PRODUCER_MODE
    )
    expect(normalize(s2LatePayload)).toBeNull()
  })

  it('requires turn correlation for same-session ended plugin matches and ignores blank session_id (#78008)', () => {
    const PROMPT_1 = '11111111-1111-4111-8111-111111111111'
    const PROMPT_2 = '22222222-2222-4222-8222-222222222222'
    const state = createHookListenerState()
    const pwdInput = { command: 'pwd' }

    withClaudeToolRequestId(state, PANE_KEY, 'PreToolUse', {
      session_id: '  S1  ',
      prompt_id: PROMPT_1,
      tool_name: 'Bash',
      tool_input: pwdInput,
      tool_use_id: 'toolu_plugin_s1_p1'
    })
    withClaudeToolRequestId(state, PANE_KEY, 'Stop', { session_id: 'S1', prompt_id: PROMPT_1 })

    const s1Prompt1Late = {
      hook_event_name: 'PermissionRequest',
      session_id: 'S1',
      prompt_id: PROMPT_1,
      tool_name: 'Bash',
      tool_input: pwdInput
    }
    const s1Prompt2Lead = {
      hook_event_name: 'PermissionRequest',
      session_id: 'S1',
      prompt_id: PROMPT_2,
      tool_name: 'Bash',
      tool_input: pwdInput
    }
    const s1NoPromptLead = {
      hook_event_name: 'PermissionRequest',
      session_id: 'S1',
      tool_name: 'Bash',
      tool_input: pwdInput
    }

    expect(
      hasClaudePluginPermissionOrigin(state, PANE_KEY, 'PermissionRequest', s1Prompt1Late)
    ).toBe(true)
    expect(
      hasClaudePluginPermissionOrigin(state, PANE_KEY, 'PermissionRequest', s1Prompt2Lead)
    ).toBe(false)
    expect(
      hasClaudePluginPermissionOrigin(state, PANE_KEY, 'PermissionRequest', s1NoPromptLead)
    ).toBe(false)

    // Active nested Codex under process-less Claude owner S2 with S1 in priorSessions.
    admitLegacyAgentStatus(
      state,
      'main-status-update',
      {
        paneKey: PANE_KEY,
        worktreeId: 'wt-1',
        connectionId: null,
        agentPresence: { agent: 'claude', session: 'S2', priorSessions: ['S1'] },
        providerSession: { key: 'session_id', id: 'codex-1' },
        hostEvidenceObservedAt: Date.now(),
        payload: { agentType: 'codex', state: 'working', prompt: 'nested' }
      },
      AGENT_STATUS_2A_CURRENT_PRODUCER_MODE
    )

    const normalize = (payload: Record<string, unknown>) =>
      normalizeHookPayload(
        state,
        'claude',
        { env: 'production', paneKey: PANE_KEY, tabId: 'tab-1', worktreeId: 'wt-1', payload },
        'production'
      )

    expect(normalize(s1Prompt1Late)).toBeNull()
    const nextTurn = normalize(s1Prompt2Lead)
    expect(nextTurn).toMatchObject({
      providerSession: { id: 'S1' },
      payload: { state: 'waiting' }
    })
    expect(nextTurn?.pluginOriginToolRequest).toBeUndefined()
    expect(normalize(s1NoPromptLead)?.pluginOriginToolRequest).toBeUndefined()

    // Explicit UserPromptSubmit in S1 prunes S1's turn-less ended plugin entries without dropping S2's.
    const lsInput = { command: 'ls' }
    withClaudeToolRequestId(state, PANE_KEY, 'PreToolUse', {
      session_id: 'S1',
      tool_name: 'Bash',
      tool_input: lsInput,
      tool_use_id: 'toolu_plugin_s1_turnless'
    })
    withClaudeToolRequestId(state, PANE_KEY, 'PreToolUse', {
      session_id: 'S2',
      tool_name: 'Bash',
      tool_input: lsInput,
      tool_use_id: 'toolu_plugin_s2_turnless'
    })
    withClaudeToolRequestId(state, PANE_KEY, 'Stop', { session_id: 'S1' })
    withClaudeToolRequestId(state, PANE_KEY, 'UserPromptSubmit', {
      session_id: 'S1',
      prompt: 'next turn'
    })
    expect(
      hasClaudePluginPermissionOrigin(state, PANE_KEY, 'PermissionRequest', {
        session_id: 'S1',
        tool_name: 'Bash',
        tool_input: lsInput
      })
    ).toBe(false)
    expect(
      hasClaudePluginPermissionOrigin(state, PANE_KEY, 'PermissionRequest', {
        session_id: 'S2',
        tool_name: 'Bash',
        tool_input: lsInput
      })
    ).toBe(true)

    // Blank/missing session_id must never enter or match the ended-plugin cache.
    const blankInput = { command: 'whoami' }
    withClaudeToolRequestId(state, PANE_KEY, 'PreToolUse', {
      session_id: '   ',
      tool_name: 'Bash',
      tool_input: blankInput,
      tool_use_id: 'toolu_plugin_blank'
    })
    withClaudeToolRequestId(state, PANE_KEY, 'PreToolUse', {
      tool_name: 'Bash',
      tool_input: blankInput,
      tool_use_id: 'toolu_plugin_missing'
    })
    withClaudeToolRequestId(state, PANE_KEY, 'Stop', {})
    expect(
      hasClaudePluginPermissionOrigin(state, PANE_KEY, 'PermissionRequest', {
        session_id: '   ',
        tool_name: 'Bash',
        tool_input: blankInput
      })
    ).toBe(false)
    expect(
      hasClaudePluginPermissionOrigin(state, PANE_KEY, 'PermissionRequest', {
        tool_name: 'Bash',
        tool_input: blankInput
      })
    ).toBe(false)
  })

  it('records capacity-evicted plugin calls within the ended-call bound (#78008)', () => {
    const promptId = '11111111-1111-4111-8111-111111111111'
    const state = createHookListenerState()
    const evictedInput = { command: 'echo evicted' }
    const pre = (
      s: ReturnType<typeof createHookListenerState>,
      id: string,
      input: Record<string, unknown>
    ) =>
      withClaudeToolRequestId(s, PANE_KEY, 'PreToolUse', {
        session_id: 'S1',
        prompt_id: promptId,
        tool_name: 'Bash',
        tool_input: input,
        tool_use_id: id
      })

    pre(state, 'toolu_plugin_evicted', evictedInput)
    for (let i = 0; i < 32; i += 1) {
      pre(state, `toolu_lead_${i}`, { command: `echo lead-${i}` })
    }
    expect(
      hasClaudePluginPermissionOrigin(state, PANE_KEY, 'PermissionRequest', {
        session_id: 'S1',
        prompt_id: promptId,
        tool_name: 'Bash',
        tool_input: evictedInput
      })
    ).toBe(true)

    const capped = createHookListenerState()
    for (let i = 0; i < 65; i += 1) {
      pre(capped, `toolu_plugin_cap_${i}`, { command: `echo plugin-${i}` })
    }
    expect(capped.claudeEndedPluginToolCallsByPaneKey.get(PANE_KEY)).toHaveLength(32)
  })

  it('skips tool-result completions and prunes turn-less ended plugin calls across SessionStart (#78008)', () => {
    const promptId = '11111111-1111-4111-8111-111111111111'
    const pwdInput = { command: 'pwd' }
    const hasOrigin = (
      s: ReturnType<typeof createHookListenerState>,
      payload: Record<string, unknown>
    ) => hasClaudePluginPermissionOrigin(s, PANE_KEY, 'PermissionRequest', payload)

    for (const [event, extra] of [
      ['PostToolUse', { tool_use_id: 'toolu_plugin_done' }],
      ['PostToolUseFailure', { tool_use_id: 'toolu_plugin_done' }],
      ['PostToolBatch', { tool_calls: [{ tool_use_id: 'toolu_plugin_done' }] }]
    ] as const) {
      const s = createHookListenerState()
      const base = {
        session_id: 'S1',
        prompt_id: promptId,
        tool_name: 'Bash',
        tool_input: pwdInput
      }
      withClaudeToolRequestId(s, PANE_KEY, 'PreToolUse', {
        ...base,
        tool_use_id: 'toolu_plugin_done'
      })
      withClaudeToolRequestId(s, PANE_KEY, event, {
        session_id: 'S1',
        prompt_id: promptId,
        ...extra
      })
      expect(hasOrigin(s, base)).toBe(false)
    }

    // SessionStart(clear) for S2 prunes S1's turn-less entries while preserving prompt-tagged ones.
    const s = createHookListenerState()
    const subInput = { command: 'echo sub' }
    const send = (event: string, payload: Record<string, unknown>) =>
      withClaudeToolRequestId(s, PANE_KEY, event, payload)
    send('PreToolUse', {
      session_id: 'S1',
      tool_name: 'Bash',
      tool_input: pwdInput,
      tool_use_id: 'toolu_plugin_s1_turnless'
    })
    send('PreToolUse', {
      session_id: 'S1',
      prompt_id: promptId,
      tool_name: 'Bash',
      tool_input: pwdInput,
      tool_use_id: 'toolu_plugin_s1_tagged'
    })
    send('PreToolUse', {
      session_id: 'S1',
      agent_id: 'sub-1',
      tool_name: 'Bash',
      tool_input: subInput,
      tool_use_id: 'toolu_plugin_sub'
    })
    send('Stop', { session_id: 'S1' })
    send('SubagentStop', { session_id: 'S1', agent_id: 'sub-1' })
    send('UserPromptSubmit', { session_id: 'S1', prompt: 'continue' })
    expect(hasOrigin(s, { session_id: 'S1', tool_name: 'Bash', tool_input: pwdInput })).toBe(false)
    expect(
      hasOrigin(s, { session_id: 'S1', agent_id: 'sub-1', tool_name: 'Bash', tool_input: subInput })
    ).toBe(true)

    send('SessionStart', { source: 'clear', session_id: 'S2' })
    expect(
      hasOrigin(s, { session_id: 'S1', agent_id: 'sub-1', tool_name: 'Bash', tool_input: subInput })
    ).toBe(false)
    expect(
      hasOrigin(s, {
        session_id: 'S1',
        prompt_id: promptId,
        tool_name: 'Bash',
        tool_input: pwdInput
      })
    ).toBe(true)
  })
})
