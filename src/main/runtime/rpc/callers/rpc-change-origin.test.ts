import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationRequestEvidence } from '../../../../cli/orchestration/identity/orchestration-compatibility-envelope'
import { AgentJournalHarnessSwitchSchema } from '../../../../shared/agent-session/journal/agent-session-status-row-schemas'
import * as ps from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { agentSessionGoalCheckDisplay } from '../../../../shared/agent-session/thread-goals/agent-session-goal-check-display'
import { latestNativeChatOrcaStopCut } from '../../../../shared/native-chat/transcript/continuation/native-chat-orca-stop-cut'
import * as core from '../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-core-params'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { resolveAdmittedTargetSelection } from '../../../native-chat/agent-session-wire/operations/structured-agent-session-target-selection'
import { runWithActiveRpcCaller } from './active-call'
import { DESKTOP_RPC_CALLER, LOCAL_CLI_RPC_CALLER } from './rpc-caller-identity'
import { botUpdateChangeOriginOf, changeOriginOf } from './rpc-change-origin'

describe('host provenance extraction, strict schemas, and boundary invariants', () => {
  afterEach(() => setStructuredAgentSessionHost(null))

  it('extracts authoritative origin across surfaces, tokens, sessions, paired devices, and plugins', () => {
    const bA = makeTestBot({ id: 'a', folderWorkspaceId: 'wa', chatSessionId: 'sa' })
    const bB = makeTestBot({ id: 'b', folderWorkspaceId: 'wb', chatSessionId: 'sb' })
    const bots = { enabled: () => true, list: () => [bA, bB] }
    const rt = { bots, lookAround: { botOfLook: () => null } }
    const als = '11111111-1111-4111-8111-111111111111'
    const [wA, wB] = [folderWorkspaceKey('wa'), folderWorkspaceKey('wb')]
    const ws: Record<string, string> = { sa: wA, sb: wB, su: 'folder:x', [als]: 'folder:x' }
    const botOfTokenFn = (_r: unknown, t?: string) =>
      t === 'ta'
        ? ({ kind: 'bot', bot: bA } as const)
        : ({ kind: t === 'te' ? 'ended' : 'owner' } as const)
    const opts = { now: 1234, botOfTokenFn }
    const store = {
      getRecord: (id: string) => (ws[id] ? { sessionId: id } : null),
      getConversation: (id: string) => (ws[id] ? { location: { workspaceId: ws[id] } } : null)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow host store stub.
    setStructuredAgentSessionHost({ deps: { store } } as never)
    const evOf = (sid?: string) =>
      sid ? { orchestrationCompatibilityEvidence: { agentSessionId: sid } } : {}
    const cli = (sid?: string, botToken?: string) => {
      const c = { caller: LOCAL_CLI_RPC_CALLER, ...evOf(sid), runtime: rt }
      return botUpdateChangeOriginOf(c, { botToken }, opts)
    }
    const dev = (deviceId: string, agent?: true) => {
      const caller = { kind: 'paired-device' as const, deviceId, ...(agent ? { agent } : {}) }
      const c = { caller, pairedDeviceId: deviceId, ...evOf('sa'), runtime: rt }
      return botUpdateChangeOriginOf(c, { botToken: 'ta' }, opts)
    }
    const o = (via?: string, by?: unknown) => {
      const r: Record<string, unknown> = { at: 1234 }
      return Object.assign(r, via && { via }, by && { by })
    }
    const dsk = (s: 'settings' | 'composer') =>
      changeOriginOf({ caller: DESKTOP_RPC_CALLER }, s, opts)
    const alsRes = runWithActiveRpcCaller(LOCAL_CLI_RPC_CALLER, () => cli(), als)
    const plug = { caller: DESKTOP_RPC_CALLER, plugin: { key: 'p', name: 'P' } }
    const checks: [unknown, unknown][] = [
      [dsk('settings'), o('settings')],
      [dsk('composer'), o('composer')],
      [dev('d1'), o('settings', { kind: 'device', deviceId: 'd1' })],
      [cli(), o('cli')],
      [cli('sa', 'ta'), o('cli', { kind: 'bot', botId: 'a', sessionId: 'sa' })],
      [cli('sb', 'ta'), o('cli', { kind: 'bot', botId: 'a' })],
      [cli('su', 'te'), o('cli', { kind: 'session', sessionId: 'su' })],
      [alsRes, o('cli', { kind: 'session', sessionId: als })],
      [cli('sb'), o('cli', { kind: 'bot', botId: 'b', sessionId: 'sb' })],
      [cli('forged'), o('cli')],
      [dev('dr', true), o('cli', { kind: 'device', deviceId: 'dr' })],
      [botUpdateChangeOriginOf(plug, {}, opts), o()],
      [changeOriginOf({}, 'composer', opts), o()]
    ]
    expect(checks.map(([g]) => g)).toEqual(checks.map(([, e]) => e))
  })

  it('validates schemas, strips forged metadata, splits equality, and ignores same-agent rows', () => {
    const envelope = {
      sessionId: 's',
      clientOperationId: 'o',
      expectedRuntimeFence: 1,
      payloadFingerprint: 'f'
    }
    const ok = { at: 100, via: 'cli' as const, by: { kind: 'bot' as const, botId: 'b1' }, x: 1 }
    const base = { agent: 'codex' as const, options: { model: 'gpt-5.4' } }
    const a = { ...base, modelLabel: 'GPT-5.4', changedBy: { at: 1, via: 'cli' as const } }
    const b = { ...a, changedBy: { at: 2, via: 'settings' as const } }
    const bad = 'x'.repeat(257)
    const body = { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hi' }] }
    const hs = (x: Record<string, unknown>) =>
      AgentJournalHarnessSwitchSchema.safeParse({ fromAgent: 'claude', toAgent: 'codex', ...x })
        .success
    const forged = { ...base, changedBy: ok, modelLabel: 'Fake' }
    expect(
      resolveAdmittedTargetSelection({ targetSelection: forged }, null).targetSelection
    ).toEqual(base)
    const pmc = { fromModel: 'a', toModel: 'b', changedBy: ok }
    const byS = { at: 10, via: 'cli', by: { kind: 'session', sessionId: 's1' } }
    const hRow = {
      fromAgent: 'claude',
      toAgent: 'codex',
      ...pmc,
      fromModelLabel: 'A',
      toModelLabel: 'B'
    }
    const flds = { defaultSwitchDismissedAt: 10, pendingModelChange: pmc }
    const ts = { agent: 'codex', modelLabel: 'G', changedBy: ok }
    const badSet = { envelope, targetSelection: { agent: 'codex', changedBy: ok } }
    const badSend = { envelope, targetSelection: { agent: 'codex', modelLabel: 'F' }, body }
    const good = [
      ps.isAgentSessionChangeOrigin(ok),
      ps.isStructuredAgentSessionTargetSelection(ts),
      ps.isAgentSessionHarnessSwitchRow(hRow),
      ps.hasValidOptionalProviderSwitchFields(flds),
      hs({ toAgent: 'claude', fromModelLabel: 'O', toModelLabel: 'S', changedBy: byS }),
      ps.structuredTargetSelectionsEqual(a, b)
    ]
    const fail = [
      core.SetTargetSelectionParams.safeParse(badSet).success,
      core.SendParams.safeParse(badSend).success,
      ps.isAgentSessionChangeOrigin({ at: -1 }),
      ps.isAgentSessionChangeOrigin({ at: 1.5 }),
      ps.isAgentSessionChangeOrigin({ at: 1, by: { kind: 'device', deviceId: bad } }),
      ps.hasValidOptionalProviderSwitchFields({ defaultSwitchDismissedAt: -1 }),
      hs({ changedBy: { at: 10, by: { kind: 'bot', botId: bad } } }),
      ps.stagedTargetSelectionsEqual(a, b)
    ]
    expect([good.every(Boolean), fail.some(Boolean)]).toEqual([true, false])
    const ev = new OrchestrationRequestEvidence({ ORCA_AGENT_SESSION_ID: 's-local' })
    const evFor = (remote: boolean) =>
      ev.envelopeFor('bots.update', { remote, mutation: true, requestId: undefined })
    expect(evFor(false)).toEqual({
      orchestrationCompatibilityEvidence: { agentSessionId: 's-local' }
    })
    expect(evFor(true)).toEqual({})
    const mk = (s: number, bd: Record<string, unknown>, t?: string) => {
      const turnScope = t ? { turnScope: { kind: 'turn', turnItemId: t } } : {}
      const it = { itemId: t ? `i${s}` : `turn-${s}`, revision: 1, sequence: s, observedAt: s }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow journal item fixture.
      return { ...it, body: bd, ...turnScope } as never
    }
    const ca = { fromAgent: 'claude', toAgent: 'claude' }
    const ps2 = [
      ps.AGENT_SESSION_MODEL_SWITCHED_PRESENTATION,
      ps.AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION
    ]
    const same = ps2.map((p, i) =>
      mk(3 + i, { kind: 'status', presentation: p, text: 'x', harnessSwitch: ca })
    )
    const goal = { objective: 'Keep', status: 'active' as const, updatedAt: 1 }
    const gRow = mk(1, { kind: 'status', text: '', threadGoal: { state: 'set', goal } })
    const tRow = mk(1, {
      kind: 'turn',
      turnId: 't1',
      state: 'interrupted',
      outcome: 'interruption'
    })
    const sRow = mk(2, { kind: 'status', text: 'S', orcaStop: { cause: 'crash' } }, 'turn-1')
    expect(agentSessionGoalCheckDisplay(null, [gRow, ...same])).toEqual(goal)
    expect(latestNativeChatOrcaStopCut([tRow, sRow, ...same], [])?.cause).toBe('crash')
  })
})
