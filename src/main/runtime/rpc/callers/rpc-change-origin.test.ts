import { afterEach, describe, expect, it } from 'vitest'
import { AgentJournalHarnessSwitchSchema } from '../../../../shared/agent-session/journal/agent-session-status-row-schemas'
import * as ps from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { agentSessionGoalCheckDisplay } from '../../../../shared/agent-session/thread-goals/agent-session-goal-check-display'
import { latestNativeChatOrcaStopCut } from '../../../../shared/native-chat/transcript/continuation/native-chat-orca-stop-cut'
import * as core from '../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-core-params'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { makeTestBot } from '../../../bots/core/bot.test-fixture'
import { effectiveHandoverExecutionOptions } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-handover-dispatch'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { resolveSwitchModelDisplayLabel } from '../../../native-chat/agent-session-wire/operations/structured-agent-session-provider-handoff'
import { resolveAdmittedTargetSelection } from '../../../native-chat/agent-session-wire/operations/structured-agent-session-target-selection'
import { buildLaunchOptionsPatch } from '../../agent-session/records/agent-session-record-options'
import { runWithActiveRpcCaller } from './active-call'
import { DESKTOP_RPC_CALLER, LOCAL_CLI_RPC_CALLER } from './rpc-caller-identity'
import { botUpdateChangeOriginOf, changeOriginOf } from './rpc-change-origin'

describe('host provenance extraction, strict schemas, and boundary invariants', () => {
  afterEach(() => setStructuredAgentSessionHost(null))

  it('extracts authoritative origin across surfaces, tokens, sessions, paired devices, and plugins', () => {
    const [D, L] = [DESKTOP_RPC_CALLER, LOCAL_CLI_RPC_CALLER]
    const bA = makeTestBot({ id: 'a', folderWorkspaceId: 'wa', chatSessionId: 'sa' })
    const bB = makeTestBot({ id: 'b', folderWorkspaceId: 'wb', chatSessionId: 'sb' })
    const lookAround = { botOfLook: () => null }
    const rt = { bots: { enabled: () => true, list: () => [bA, bB] }, lookAround }
    const als = '11111111-1111-4111-8111-111111111111'
    const [wA, wB] = [folderWorkspaceKey('wa'), folderWorkspaceKey('wb')]
    const ws: Record<string, string> = { sa: wA, sb: wB, su: 'folder:x', [als]: 'folder:x' }
    const botOfTokenFn = (_r: unknown, t?: string) =>
      t === 'ta'
        ? ({ kind: 'bot', bot: bA } as const)
        : ({ kind: t === 'te' ? 'ended' : 'owner' } as const)
    const opts = { now: 1234, botOfTokenFn }
    const getRecord = (id: string) => (ws[id] ? { sessionId: id } : null)
    const getConversation = (i: string) => (ws[i] ? { location: { workspaceId: ws[i] } } : null)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow host store stub.
    setStructuredAgentSessionHost({ deps: { store: { getRecord, getConversation } } } as never)
    const ev = (s?: string) =>
      s ? { orchestrationCompatibilityEvidence: { agentSessionId: s } } : {}
    const cli = (s?: string, botToken?: string) =>
      botUpdateChangeOriginOf({ caller: L, ...ev(s), runtime: rt }, { botToken }, opts)
    const dev = (deviceId: string, agent?: true) => {
      const caller = { kind: 'paired-device' as const, deviceId, ...(agent ? { agent } : {}) }
      const c = { caller, pairedDeviceId: deviceId, ...ev('sa'), runtime: rt }
      return botUpdateChangeOriginOf(c, { botToken: 'ta' }, opts)
    }
    const o = (v?: string, by?: object) => ({ at: 1234, ...(v && { via: v }), ...(by && { by }) })
    const dsk = (s: 'settings' | 'composer') => changeOriginOf({ caller: D }, s, opts)
    const checks: [unknown, unknown][] = [
      [dsk('settings'), o('settings')],
      [dsk('composer'), o('composer')],
      [dev('d1'), o('settings', { kind: 'device', deviceId: 'd1' })],
      [cli(), o('cli')],
      [cli('sa', 'ta'), o('cli', { kind: 'bot', botId: 'a', sessionId: 'sa' })],
      [cli('sb', 'ta'), o('cli', { kind: 'bot', botId: 'a' })],
      [cli('su', 'te'), o('cli', { kind: 'session', sessionId: 'su' })],
      [runWithActiveRpcCaller(L, () => cli(), als), o('cli', { kind: 'session', sessionId: als })],
      [cli('sb'), o('cli', { kind: 'bot', botId: 'b', sessionId: 'sb' })],
      [cli('forged'), o('cli')],
      [dev('dr', true), o('cli', { kind: 'device', deviceId: 'dr' })],
      [botUpdateChangeOriginOf({ caller: D, plugin: { key: 'p', name: 'P' } }, {}, opts), o()],
      [changeOriginOf({}, 'composer', opts), o()]
    ]
    expect(checks.map(([g]) => g)).toEqual(checks.map(([, e]) => e))
  })

  it('validates schemas, strips forged metadata, clamps long labels, preserves non-switch options, and ignores same-agent rows', async () => {
    const e0 = { sessionId: 'session-1', clientOperationId: 'o' }
    const env = { ...e0, expectedRuntimeFence: 1, payloadFingerprint: 'a'.repeat(64) }
    const ok = { at: 100, via: 'cli' as const, by: { kind: 'bot' as const, botId: 'b1' }, x: 1 }
    const base = { agent: 'codex' as const, options: { model: 'gpt-5.4' } }
    const a = { ...base, modelLabel: 'GPT-5.4', changedBy: { at: 1, via: 'cli' as const } }
    const b = { ...a, changedBy: { at: 2, via: 'settings' as const } }
    const bad = 'x'.repeat(257)
    const body = { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hi' }] }
    const ag = { fromAgent: 'claude', toAgent: 'codex' }
    const hs = (x: object) => AgentJournalHarnessSwitchSchema.safeParse({ ...ag, ...x }).success
    const f = { ...base, changedBy: ok, modelLabel: 'Fake' }
    const adm = resolveAdmittedTargetSelection({ targetSelection: f }, null).targetSelection
    // Forged client source='model-relay' is stripped; trusted modelRelayContinuation preserves it
    // and takes precedence over an existing settings-staged target.
    const forgedRelay = resolveAdmittedTargetSelection(
      { targetSelection: { ...base, source: 'model-relay' } },
      null
    ).targetSelection
    expect(forgedRelay).toEqual(base)
    const trustedRelay = resolveAdmittedTargetSelection(
      {
        modelRelayContinuation: true,
        continuation: true,
        targetSelection: { agent: 'claude', options: { model: 'opus' }, source: 'model-relay' }
      },
      {
        provider: 'codex',
        stagedTargetSelection: { agent: 'codex', changedBy: { at: 1, via: 'settings' } }
      }
    )
    expect(trustedRelay).toEqual({
      targetSelection: { agent: 'claude', options: { model: 'opus' }, source: 'model-relay' },
      inheritedFromStaged: false
    })
    const pmc = { fromModel: 'a', toModel: 'b', changedBy: ok }
    const byS = { at: 10, via: 'cli', by: { kind: 'session', sessionId: 's1' } }
    const hRow = { ...ag, ...pmc, fromModelLabel: 'A', toModelLabel: 'B' }
    const okSet = { envelope: env, targetSelection: { agent: 'codex' } }
    const okSend = { ...okSet, body }
    const badSet = { envelope: env, targetSelection: { agent: 'codex', changedBy: ok } }
    const badSend = { envelope: env, targetSelection: { agent: 'codex', modelLabel: 'F' }, body }
    const okHs = { toAgent: 'claude', fromModelLabel: 'O', toModelLabel: 'S', changedBy: byS }
    const isO = ps.isAgentSessionChangeOrigin
    const isF = ps.hasValidOptionalProviderSwitchFields
    const isT = ps.isStructuredAgentSessionTargetSelection
    const div = ps.modelSwitchDividerItemId
    const cases: [string, boolean, boolean][] = [
      ['origin', isO(ok), true],
      ['staged', isT({ agent: 'codex', modelLabel: 'G', changedBy: ok }), true],
      ['row', ps.isAgentSessionHarnessSwitchRow(hRow), true],
      ['fields', isF({ defaultSwitchDismissedAt: 10, pendingModelChange: pmc }), true],
      ['schema', hs(okHs), true],
      ['semanticEq', ps.structuredTargetSelectionsEqual(a, b), true],
      ['okSet', core.SetTargetSelectionParams.safeParse(okSet).success, true],
      ['okSend', core.SendParams.safeParse(okSend).success, true],
      ['strictSet', core.SetTargetSelectionParams.safeParse(badSet).success, false],
      ['strictSend', core.SendParams.safeParse(badSend).success, false],
      ['divId', div(1, pmc) !== div(1, { ...pmc, toModel: 'c' }), true],
      ['negAt', isO({ at: -1 }), false],
      ['floatAt', isO({ at: 1.5 }), false],
      ['longDev', isO({ at: 1, by: { kind: 'device', deviceId: bad } }), false],
      ['negDismissed', isF({ defaultSwitchDismissedAt: -1 }), false],
      ['longBot', hs({ changedBy: { at: 10, by: { kind: 'bot', botId: bad } } }), false],
      ['stagedEq', ps.stagedTargetSelectionsEqual(a, b), false]
    ]
    expect(cases.map(([n, g]) => [n, g])).toEqual(cases.map(([n, , w]) => [n, w]))
    const opt = { model: 'claude-sonnet-4-6' }
    const extSub = { fence: 2, targetSelection: { agent: 'codex', changedBy: ok }, options: opt }
    const rF = (n?: number) => (n ? { providerSwitchedAtFence: n } : {})
    const eff = (n?: number) => effectiveHandoverExecutionOptions(rF(n), extSub)
    expect([adm, eff(), eff(2), eff(3)]).toEqual([base, opt, opt, undefined])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test stubs.
    const empty = {} as never
    const cl = await resolveSwitchModelDisplayLabel(empty, 'claude', `${'m'.repeat(506)}[1m]`, 's1')
    expect([cl?.length, isT({ agent: 'claude', modelLabel: cl })]).toEqual([512, true])
    const label = async (_a: string, m?: string) => (m === 'a' ? 'A' : 'B').repeat(600)
    const meta = { now: 10, by: { at: 10, via: 'cli' as const }, label }
    const lease = { runtimeFence: 1 }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal record fixture.
    const r0 = { sessionId: 's1', provider: 'claude', lease, options: { model: 'a' } } as never
    const patch = await buildLaunchOptionsPatch(r0, { model: 'b' }, meta)
    const p = 'pendingModelChange' in patch ? patch.pendingModelChange : undefined
    const okP = Boolean(p && ps.isAgentSessionPendingModelChange(p))
    expect([okP, p?.fromModelLabel?.length, p?.toModelLabel?.length]).toEqual([true, 512, 512])
    const mk = (s: number, body: Record<string, unknown>, t?: string) => {
      const turnScope = t ? { turnScope: { kind: 'turn', turnItemId: t } } : {}
      const it = { itemId: t ? `i${s}` : `turn-${s}`, revision: 1, sequence: s, observedAt: s }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow journal item fixture.
      return { ...it, body, ...turnScope } as never
    }
    const ca = { fromAgent: 'claude', toAgent: 'claude' }
    const same = [
      ps.AGENT_SESSION_MODEL_SWITCHED_PRESENTATION,
      ps.AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION
    ].map((p, i) => mk(3 + i, { kind: 'status', presentation: p, text: 'x', harnessSwitch: ca }))
    const goal = { objective: 'Keep', status: 'active' as const, updatedAt: 1 }
    const gRow = mk(1, { kind: 'status', text: '', threadGoal: { state: 'set', goal } })
    const tBd = { kind: 'turn', turnId: 't1', state: 'interrupted', outcome: 'interruption' }
    const sRow = mk(2, { kind: 'status', text: 'S', orcaStop: { cause: 'crash' } }, 'turn-1')
    expect(agentSessionGoalCheckDisplay(null, [gRow, ...same])).toEqual(goal)
    expect(latestNativeChatOrcaStopCut([mk(1, tBd), sRow, ...same], [])?.cause).toBe('crash')
  })
})
