// Wire-boundary tests for Muse MSP checkpoint fork guards, lost-session warnings, and pre-dispatch attachment rejection.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { providerDiagnosticOf } from '#shared/agent-session/failures/agent-session-failure'
import { isAgentSessionRefusalError } from '#shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { agentSessionProviderHandleKey } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { SessionMcpTools } from '../../mcp-servers/session-mcp-tools'
import { spellProviderTimelineKey } from '../../native-chat/agent-session-timeline/provider-timeline-identity'
import { structuredAgentSessionForkBoundary } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-fork-boundary'
import { StructuredAgentSessionInputNotAdmitted } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { isAgentSessionOptionRejectedError } from '../../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import { AgentConversationCopyError } from '../../native-chat/conversation-adoption/agent-conversation-copy-error'
import { NO_LINKED_SKILLS } from '../../native-chat/native-chat-skill-roots'
import { recordAgentSessionProviderHandle } from '../../runtime/agent-session/ownership/agent-session-provider-handle-transition'
import { StdioMspConnection } from './msp-connection'
import { museMspLaunchPart } from './msp-launch'
import { MuseMspSessionAdapter } from './msp-session-adapter'
import {
  acquireAndOpen,
  createFakeMuseHarness,
  createFakeMuseSessionRecord,
  IDENTITY
} from './muse-msp-test-harness'

async function resolveLaunchForRecord(
  record: ReturnType<typeof createFakeMuseSessionRecord>,
  hasProviderTurn: (sessionId: string, nativeId: string, sinceFence?: number) => Promise<boolean>
) {
  const part = museMspLaunchPart({
    probeVersion: async () => ({ version: '1.4.25' }),
    savedSession: { hasProviderTurn }
  })
  return part({
    record,
    launchDirectory: async () => process.cwd(),
    environment: async () => ({ HOME: '/nonexistent', PATH: '' }),
    commandSettings: () => ({}),
    visuals: async () => null,
    linkedSkills: async () => NO_LINKED_SKILLS,
    instructions: async () => null,
    toolServers: async () => SessionMcpTools.none,
    readOnly: null,
    toolFree: false
  })
}

describe('Muse MSP fork guards, lost-session warnings, and attachment rejection', () => {
  it('unspells journal turnIds for session/fork and refuses unresolvable checkpoint turnIds before spawning', async () => {
    const h = createFakeMuseHarness('controls')
    const launches: string[][] = []
    const forkEchoScript = [
      "require('node:readline').createInterface({ input: process.stdin }).on('line', (l) => {",
      '  const m = JSON.parse(l); if (!m.id) return;',
      "  const r = m.method === 'initialize' ? { grantedCapabilities: [], experimentalApi: true }",
      "    : m.method === 'session/fork' ? { session: { sessionId: JSON.stringify({ ...m.params, commandId: undefined }) }, viewCursor: 'c1' }",
      '    : { left: true };',
      "  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: r }) + '\\n');",
      '});'
    ].join('\n')
    const adapter = new MuseMspSessionAdapter({
      resolveLaunch: async () => h.launch,
      resolveEnvironment: async () => h.launch.env,
      openConnection: (launch, handlers) => {
        launches.push([...launch.args])
        return new StdioMspConnection(
          {
            command: process.execPath,
            args: ['-e', forkEchoScript],
            cwd: process.cwd(),
            env: h.launch.env
          },
          handlers
        )
      },
      onLifecycle: () => {},
      logger: { warn: () => {}, error: () => {} }
    })
    const base = { identity: IDENTITY, accountHome: { variable: 'XDG_DATA_HOME', path: '/tmp/a' } }
    const cp = (turnId?: string) => ({
      selectedItemId: 'legacy:muse:muse-s1:m1',
      settled: true,
      ...(turnId !== undefined ? { turnId } : {})
    })

    for (const turnId of [
      undefined,
      '   ',
      'm:gen-1%3At1',
      'p:muse-other:turn-1',
      'p:muse-s1',
      'p:muse-s1:turn:extra',
      spellProviderTimelineKey('muse-s1', { source: 'provider', value: 't'.repeat(300) }),
      'p:muse-s1:bad%E0%A4%A',
      'p:muse-s1:%20'
    ]) {
      const caught: unknown = await adapter.copyConversation!({
        ...base,
        providerSessionId: 'muse-s1',
        checkpoint: cp(turnId)
      }).catch((error: unknown) => error)
      expect(isAgentSessionRefusalError(caught)).toBe(true)
      if (isAgentSessionRefusalError(caught)) {
        expect(caught.refusal).toMatchObject({
          code: 'agent_session_operation_invalid',
          details: { reason: 'savedConversationMissing' },
          createAttemptRefusedBeforeCommit: true
        })
        expect(caught.cause).toBeInstanceOf(AgentConversationCopyError)
      }
    }
    expect(launches).toEqual([])

    const sid = IDENTITY.sessionId
    const turnId = spellProviderTimelineKey('muse-s1', { source: 'provider', value: 'turn-1' })
    const turnItemId = `legacy:muse:${sid}:turn-lifecycle:${turnId}`
    const msgItemId = `legacy:muse:${sid}:m1`
    const row = { revision: 1, observedAt: 100 }
    const boundary = structuredAgentSessionForkBoundary(
      {
        sessionId: sid,
        cursor: { epoch: 'e1', sequence: 2 },
        submissions: [],
        items: [
          {
            ...row,
            itemId: turnItemId,
            sequence: 1,
            turnScope: { kind: 'thread' },
            body: { kind: 'turn', turnId, state: 'completed' }
          },
          {
            ...row,
            itemId: msgItemId,
            sequence: 2,
            turnScope: { kind: 'turn', turnItemId },
            body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Done.' }] }
          }
        ]
      },
      createFakeMuseSessionRecord(sid),
      msgItemId
    )!
    expect(boundary.checkpoint.turnId).toBe('p:muse-s1:turn-1')

    const forkCalls: unknown[] = []
    for (const [providerSessionId, checkpoint] of [
      ['muse-s1', boundary.checkpoint],
      ['muse:s/1', cp('p:muse%3As%2F1:turn%3A1%2Fa%23b')],
      ['muse-s1', cp('run-01a1afb4')],
      ['muse-s1', undefined]
    ] as const) {
      const copied = await adapter.copyConversation!({
        ...base,
        providerSessionId,
        ...(checkpoint ? { checkpoint } : {})
      })
      forkCalls.push(JSON.parse(copied.sessionId))
    }
    expect(forkCalls).toEqual([
      { sessionId: 'muse-s1', excludeItems: true, cutPoint: { lastTurnId: 'turn-1' } },
      { sessionId: 'muse:s/1', excludeItems: true, cutPoint: { lastTurnId: 'turn:1/a#b' } },
      { sessionId: 'muse-s1', excludeItems: true, cutPoint: { lastTurnId: 'run-01a1afb4' } },
      { sessionId: 'muse-s1', excludeItems: true }
    ])
  })

  it('emits sessionNotRestored on lost sessions with turns, supersedes unsaved sessions silently, and carries prior lossKeys', async () => {
    const missingLink = {
      linkId: 'muse-msp-missing-1',
      handle: { transport: 'muse-msp' as const, agent: 'muse' as const, nativeId: 'muse-missing' },
      origin: 'created' as const,
      mintedAtFence: 1,
      observedAt: 100
    }
    const lostKey = agentSessionProviderHandleKey(missingLink.handle)
    const missingRecord = {
      ...createFakeMuseSessionRecord(IDENTITY.sessionId),
      providerHandleChain: [missingLink],
      lease: {
        ...createFakeMuseSessionRecord(IDENTITY.sessionId).lease,
        runtimeFence: 2,
        provenHandleLinkId: missingLink.linkId
      }
    }

    // Case 1: previous session had turns -> passes mintedAtFence as sinceFence, sets replaces: restore-failed + warning row.
    const turnChecks: { sessionId: string; nativeId: string; sinceFence?: number }[] = []
    const withTurnsLaunch = await resolveLaunchForRecord(
      missingRecord,
      async (sessionId, nativeId, sinceFence) => {
        turnChecks.push({ sessionId, nativeId, sinceFence })
        return true
      }
    )
    const lostHarness = createFakeMuseHarness('core', {
      previous: withTurnsLaunch.launch.previous,
      lossKeys: withTurnsLaunch.launch.lossKeys,
      mayBeUnsaved: withTurnsLaunch.launch.mayBeUnsaved,
      resumeSessionId: withTurnsLaunch.launch.resumeSessionId,
      resumeCursor: withTurnsLaunch.launch.resumeCursor,
      env: {
        ...process.env,
        FAKE_MUSE_SCENARIO: 'core',
        FAKE_MUSE_START_SESSION_ID: 'muse-fresh-2'
      }
    })
    let replacedRecord: AgentSessionRecord = missingRecord
    try {
      const acq = await lostHarness.adapter.acquire({
        identity: IDENTITY,
        fence: 2,
        spawnToken: 'spawn-lost',
        permissionMode: 'ask',
        events: lostHarness.events
      })
      const opened = await lostHarness.adapter.open!({
        sessionId: IDENTITY.sessionId,
        fence: 2,
        acquisitionGeneration: acq.acquisitionGeneration,
        signal: AbortSignal.timeout(5_000)
      })
      expect(turnChecks).toEqual([
        { sessionId: IDENTITY.sessionId, nativeId: 'muse-missing', sinceFence: 1 }
      ])
      expect(opened.link?.replaces?.reason).toBe('restore-failed')
      const lossSteps = lostHarness.transitions.flatMap((t) =>
        t.steps.filter(
          (step) => step.kind === 'item' && step.resolution.kind === 'acp-loss-warning'
        )
      )
      expect(lossSteps).toHaveLength(1)
      expect(lossSteps[0]?.kind === 'item' && lossSteps[0].resolution).toMatchObject({
        kind: 'acp-loss-warning',
        identity: {
          recordId: expect.stringContaining(encodeURIComponent(`session-not-restored:${lostKey}`))
        },
        body: { kind: 'status', tone: 'warning', failure: { kind: 'sessionNotRestored' } }
      })
      replacedRecord = recordAgentSessionProviderHandle({
        record: missingRecord,
        fence: 2,
        link: opened.link!,
        now: 250
      })
    } finally {
      await lostHarness.adapter.closeAll()
    }

    // Case 2: previous created session had zero turns -> supersedesKey, no replaces, no warning row.
    const unsavedLaunch = await resolveLaunchForRecord(missingRecord, async () => false)
    const unsavedHarness = createFakeMuseHarness('core', {
      previous: unsavedLaunch.launch.previous,
      lossKeys: unsavedLaunch.launch.lossKeys,
      mayBeUnsaved: unsavedLaunch.launch.mayBeUnsaved,
      resumeSessionId: unsavedLaunch.launch.resumeSessionId,
      resumeCursor: unsavedLaunch.launch.resumeCursor,
      env: {
        ...process.env,
        FAKE_MUSE_SCENARIO: 'core',
        FAKE_MUSE_START_SESSION_ID: 'muse-fresh-3'
      }
    })
    try {
      const acq = await unsavedHarness.adapter.acquire({
        identity: IDENTITY,
        fence: 2,
        spawnToken: 'spawn-unsaved',
        permissionMode: 'ask',
        events: unsavedHarness.events
      })
      const opened = await unsavedHarness.adapter.open!({
        sessionId: IDENTITY.sessionId,
        fence: 2,
        acquisitionGeneration: acq.acquisitionGeneration,
        signal: AbortSignal.timeout(5_000)
      })
      expect(opened.link?.supersedesKey).toBe(lostKey)
      expect(opened.link?.replaces).toBeUndefined()
      const lossSteps = unsavedHarness.transitions.flatMap((t) =>
        t.steps.filter(
          (step) => step.kind === 'item' && step.resolution.kind === 'acp-loss-warning'
        )
      )
      expect(lossSteps).toHaveLength(0)
      const superseded = recordAgentSessionProviderHandle({
        record: missingRecord,
        fence: 2,
        link: opened.link!,
        now: 260
      })
      expect(superseded.providerHandleChain).toHaveLength(1)
      expect(superseded.providerHandleChain[0]?.handle.nativeId).toBe('muse-fresh-3')
    } finally {
      await unsavedHarness.adapter.closeAll()
    }

    // Case 3: subsequent reopen reads prior restore-failed lossKeys via museMspLaunchPart.
    const reopenLaunch = await resolveLaunchForRecord(replacedRecord, async () => true)
    expect(reopenLaunch.launch.lossKeys).toEqual([
      expect.objectContaining({ key: lostKey, reason: 'restore-failed' })
    ])
    const reopenHarness = createFakeMuseHarness('core', {
      previous: reopenLaunch.launch.previous,
      lossKeys: reopenLaunch.launch.lossKeys,
      mayBeUnsaved: reopenLaunch.launch.mayBeUnsaved,
      resumeSessionId: reopenLaunch.launch.resumeSessionId,
      resumeCursor: reopenLaunch.launch.resumeCursor
    })
    try {
      await acquireAndOpen(reopenHarness)
      const carriedSteps = reopenHarness.transitions.flatMap((t) =>
        t.steps.filter(
          (step) => step.kind === 'item' && step.resolution.kind === 'acp-loss-warning'
        )
      )
      expect(carriedSteps).toHaveLength(1)
      expect(carriedSteps[0]?.kind === 'item' && carriedSteps[0].resolution).toMatchObject({
        kind: 'acp-loss-warning',
        identity: {
          recordId: expect.stringContaining(encodeURIComponent(`session-not-restored:${lostKey}`))
        },
        body: { kind: 'status', tone: 'warning', failure: { kind: 'sessionNotRestored' } }
      })
    } finally {
      await reopenHarness.adapter.closeAll()
    }
  })

  it('rejects unreadable or unsupported attachments locally before preparation hooks or option RPCs', async () => {
    const h = createFakeMuseHarness('controls')
    const imgDir = mkdtempSync(join(tmpdir(), 'muse-msp-img-'))
    try {
      await acquireAndOpen(h)
      const hooksCalled: string[] = []
      // Fake server rejects session/setReasoningEffort, so passing effort proves no option RPC ran.
      const missingResult = await h.adapter.dispatch({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        clientMessageId: 'cm-img-missing',
        executionOptions: { effort: 'high' },
        onInputPreparation: () => hooksCalled.push('prepare'),
        onExecutionSnapshot: () => hooksCalled.push('snapshot'),
        beforeDispatch: async () => {
          hooksCalled.push('beforeDispatch')
        },
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'image-ref', path: join(imgDir, 'deleted.png') }]
        }
      })
      expect(missingResult).toMatchObject({
        state: 'rejected',
        rejection: { kind: 'attachmentUnreadable', neverReachedAgent: true }
      })
      expect(hooksCalled).toEqual([])
      expect(h.adapter.heldSends(IDENTITY.sessionId)?.has('cm-img-missing')).toBe(false)

      const unsupportedResult = await h.adapter.dispatch({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        clientMessageId: 'cm-img-unsupported',
        executionOptions: { effort: 'high' },
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'image-ref', path: join(imgDir, 'notes.txt') }]
        }
      })
      expect(unsupportedResult).toMatchObject({
        state: 'rejected',
        rejection: {
          kind: 'attachmentInvalid',
          attachment: { reason: 'unsupportedType' },
          neverReachedAgent: true
        }
      })

      const aborted = new AbortController()
      aborted.abort(new DOMException('Cancelled', 'AbortError'))
      await expect(
        h.adapter.dispatch({
          sessionId: IDENTITY.sessionId,
          fence: 1,
          clientMessageId: 'cm-img-aborted',
          signal: aborted.signal,
          body: {
            kind: 'message',
            role: 'user',
            blocks: [{ type: 'image-ref', path: join(imgDir, 'deleted.png') }]
          }
        })
      ).rejects.toMatchObject({ name: 'AbortError' })
    } finally {
      rmSync(imgDir, { recursive: true, force: true })
      await h.adapter.closeAll()
    }
  })

  it('wraps pre-dispatch option failures as option rejections while preserving aborts, disconnects, and restarts', async () => {
    const optionScript = `require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
      const msg = JSON.parse(line); if (!msg.id) return;
      const send = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\\n');
      const fail = (message) => send({ id: msg.id, error: { code: -32030, message } });
      if (msg.method === 'initialize') return send({ id: msg.id, result: { grantedCapabilities: [], experimentalApi: true } });
      if (msg.method === 'session/start') return send({ id: msg.id, result: { session: { sessionId: 'muse-s1', model: { modelId: 'muse-opus' }, reasoningEffort: 'medium', approvalMode: 'onRequest' }, viewCursor: 'c1' } });
      if (msg.method === 'turn/start') {
        if (msg.params?.input?.[0]?.text === 'auth-turn') return fail('Authentication required for Muse');
        return send({ id: msg.id, result: { commandId: msg.params.commandId, status: 'accepted', disposition: 'started', turnId: 'turn-1' } });
      }
      if (msg.method === 'session/setReasoningEffort') return fail('Effort unsupported');
      if (msg.method !== 'session/setModel') return send({ id: msg.id, result: { models: [], skills: [], left: true } });
      const model = msg.params?.model?.modelId;
      if (model === 'muse-hold') return;
      if (model === 'muse-exit') return process.exit(1);
      if (model === 'muse-pro') send({ method: 'session/reasoningEffortChanged', params: { sessionId: 'muse-s1', reasoningEffort: 'high' } });
      if (model === 'muse-pro' || model === 'muse-ok') return send({ id: msg.id, result: { ok: true } });
      fail(model === 'muse-auth' ? 'Please log in to Muse' : 'Model unavailable');
    });`
    const muse = createFakeMuseHarness('controls', { prefixArgs: ['-e', optionScript] })
    let permissionMode: 'ask' | 'auto' = 'ask'
    try {
      await acquireAndOpen(muse, () => permissionMode)
      const send = (
        clientMessageId: string,
        executionOptions: { model?: string; effort?: string },
        extra?: Partial<Parameters<typeof muse.adapter.dispatch>[0]>
      ) =>
        muse.adapter.dispatch({
          sessionId: IDENTITY.sessionId,
          fence: 1,
          clientMessageId,
          executionOptions,
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hello' }] },
          ...extra
        })
      const detail = (text: string) => ({ text, audience: 'person' })
      for (const [id, options, authText, rpcText] of [
        ['cm-model', { model: 'muse-bad' }, undefined, 'Model unavailable'],
        ['cm-effort', { effort: 'high' }, undefined, 'Effort unsupported'],
        ['cm-auth', { model: 'muse-auth' }, 'Please log in to Muse', undefined],
        ['cm-local', { effort: 'not logged in' }, undefined, undefined]
      ] as const) {
        const caught: unknown = await send(id, options).catch((error: unknown) => error)
        expect(isAgentSessionOptionRejectedError(caught)).toBe(true)
        if (isAgentSessionOptionRejectedError(caught)) {
          expect(caught.rejection).toEqual(
            authText ? { kind: 'notSignedIn', detail: detail(authText) } : undefined
          )
          expect(providerDiagnosticOf(caught)).toEqual(rpcText ? detail(rpcText) : undefined)
        }
      }

      const abort = new AbortController()
      const triggerAbort = () =>
        queueMicrotask(() => abort.abort(new DOMException('Cancelled', 'AbortError')))
      const abortOpts = { signal: abort.signal, onInputPreparation: triggerAbort }
      const aborted = send('cm-abort', { model: 'muse-hold' }, abortOpts)
      await expect(aborted).rejects.toMatchObject({ name: 'AbortError' })

      let staleCalls = 0
      const isCurrent = () => staleCalls++ === 0
      expect(await send('cm-stale', { model: 'muse-bad' }, { isCurrent })).toMatchObject({
        state: 'rejected',
        rejection: { kind: 'notDelivered', neverReachedAgent: true }
      })

      const escalateMode = () => {
        permissionMode = 'auto'
      }
      const perm = send('cm-perm', { model: 'muse-ok' }, { onInputPreparation: escalateMode })
      await expect(perm).rejects.toMatchObject({ reason: 'permission' })
      permissionMode = 'ask'

      expect(
        await send(
          'cm-turn-auth',
          {},
          {
            body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'auth-turn' }] }
          }
        )
      ).toMatchObject({
        state: 'rejected',
        rejection: {
          kind: 'notSignedIn',
          agent: 'muse',
          detail: detail('Authentication required for Muse')
        }
      })

      expect((await send('cm-sync', { model: 'muse-pro', effort: 'high' })).state).toBe('accepted')

      const exitSteer = send('cm-exit', { model: 'muse-exit' }, { liveTurnId: 'p:muse-s1:turn-1' })
      await expect(exitSteer).rejects.toBeInstanceOf(StructuredAgentSessionInputNotAdmitted)
    } finally {
      await muse.adapter.closeAll()
    }
  })

  it.each([
    [
      [{ modelId: 'muse-active', displayLabel: 'Active', isActive: true }],
      undefined,
      'muse-active',
      ''
    ],
    [[], undefined, 'muse-default', ''],
    [
      [{ modelId: 'muse-active', displayLabel: 'Active', isActive: true }],
      'muse-own',
      'muse-own',
      'muse-own'
    ]
  ])(
    'reports only the model the session names, showing the catalog one beside it (%j, %s)',
    async (active, own, shown, reported) => {
      const models = [
        { modelId: 'muse-default', displayLabel: 'Default', isDefault: true },
        ...active
      ]
      const session = {
        sessionId: 'muse-s1',
        approvalMode: 'onRequest',
        ...(own ? { model: { modelId: own } } : {})
      }
      const script = `require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
        const msg = JSON.parse(line); if (!msg.id) return;
        const result = msg.method === 'initialize' ? { grantedCapabilities: [], experimentalApi: true }
          : msg.method === 'session/start' ? { session: ${JSON.stringify(session)}, viewCursor: 'c1' }
          : { models: ${JSON.stringify(models)}, skills: [] };
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\\n');
      });`
      const muse = createFakeMuseHarness('controls', { prefixArgs: ['-e', script] })
      try {
        const { acquisitionGeneration } = await muse.adapter.acquire({
          identity: IDENTITY,
          fence: 1,
          spawnToken: 'spawn-model',
          events: muse.events
        })
        const opened = await muse.adapter.open({
          sessionId: IDENTITY.sessionId,
          fence: 1,
          acquisitionGeneration,
          signal: AbortSignal.timeout(5_000)
        })
        expect([opened.reportedOptions.model, opened.reportedModel]).toEqual([shown, reported])
      } finally {
        await muse.adapter.closeAll()
      }
    }
  )
})
