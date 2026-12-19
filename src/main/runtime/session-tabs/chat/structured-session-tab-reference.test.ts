import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'
import {
  admitStructuredSessionTabPublication,
  projectStructuredSessionTab
} from './structured-session-tab-publication'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { projectVisibleStructuredSessionTabsBatch } from './structured-session-recovery-tab-projection'
import {
  applyChatTabReference,
  chatTabReferenceForPublication
} from './structured-session-chat-tab-reference'

const WORKTREE = 'repo::/repo'
const SESSION = 'sess-1'

function snapshot(
  tabs: RuntimeMobileSessionTabsSnapshot['tabs']
): RuntimeMobileSessionTabsSnapshot {
  return {
    worktree: WORKTREE,
    publicationEpoch: 'epoch',
    snapshotVersion: 1,
    activeGroupId: 'group',
    activeTabId: null,
    activeTabType: null,
    tabGroups: [{ id: 'group', activeTabId: null, tabOrder: tabs.map((tab) => tab.id) }],
    tabs
  }
}

function runtimeWith(initial?: RuntimeMobileSessionTabsSnapshot) {
  const snapshots = new Map(initial ? [[WORKTREE, initial]] : [])
  const emitted: RuntimeMobileSessionTabsSnapshot[] = []
  return {
    mobileSessionTabsByWorktree: snapshots,
    storeMobileSessionSnapshot: (worktree: string, next: RuntimeMobileSessionTabsSnapshot) => {
      snapshots.set(worktree, next)
      return next
    },
    reopenClosedMobileSessionTab: () => {},
    resolveLocalStructuredSessionSnapshotWorktreeId: () => WORKTREE,
    resolveLocalStructuredSessionSnapshotDestination: () => WORKTREE,
    mainLayoutTabOfRow: (_worktree: string, rowId: string) =>
      rowId === `agent-session:${SESSION}` ? 'chat-slot-0' : undefined,
    mainLayoutWorkspace: (): WorkspaceLayout | undefined => layoutWithSlots(1),
    emitted
  }
}

function layoutWithSlots(count: number): WorkspaceLayout {
  return {
    worktreeId: WORKTREE,
    tabs: Array.from({ length: count }, (_, index) => ({
      id: `chat-slot-${index}`,
      kind: 'agent-session' as const,
      entityId: SESSION,
      agentSessionAgent: 'codex' as const,
      createdAt: 0,
      customTitle: null,
      color: null
    })),
    groups: []
  }
}

const publish = (
  runtime: ReturnType<typeof runtimeWith>,
  input: Partial<Parameters<typeof projectStructuredSessionTab>[1]> = {}
) =>
  projectStructuredSessionTab(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the publication reads only the seeded runtime methods and snapshot map.
    runtime as unknown as Parameters<typeof projectStructuredSessionTab>[0],
    { workspaceId: WORKTREE, sessionId: SESSION, agent: 'codex', activate: false, ...input },
    (next) => runtime.emitted.push(next)
  )

afterEach(() => setStructuredAgentSessionHost(null))

describe('chat tab reference publication', () => {
  it('attaches an explicit real slot and never derives one from the session id', () => {
    const runtime = runtimeWith()
    runtime.mainLayoutWorkspace = () => layoutWithSlots(0)
    runtime.mainLayoutTabOfRow = () => undefined
    publish(runtime, { referenceTabId: 'agent-chat-tab-v1-reopened' })
    expect(runtime.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]?.tabReference).toEqual({
      unifiedTabId: 'agent-chat-tab-v1-reopened',
      kind: 'chat',
      orcaSessionId: SESSION
    })
    const aliasOnly = runtimeWith()
    aliasOnly.mainLayoutTabOfRow = () => undefined
    publish(aliasOnly)
    expect(
      aliasOnly.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]?.tabReference
    ).toBeUndefined()
  })

  it('upgrades a restored alias when the authoritative slot arrives, even without activation', () => {
    const runtime = runtimeWith(
      snapshot([
        {
          type: 'agent-session',
          id: `agent-session:${SESSION}`,
          title: 'Chat',
          sessionId: SESSION,
          agent: 'codex',
          isActive: false
        }
      ])
    )
    publish(runtime, { referenceTabId: 'chat-slot-0' })
    expect(runtime.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]?.tabReference).toEqual({
      unifiedTabId: 'chat-slot-0',
      kind: 'chat',
      orcaSessionId: SESSION
    })
    expect(runtime.emitted).toHaveLength(1)
  })

  it('does not guess among multiple slots, but accepts an explicit disambiguating tabId', () => {
    const runtime = runtimeWith()
    runtime.mainLayoutWorkspace = () => layoutWithSlots(2)
    publish(runtime)
    expect(runtime.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]?.tabReference).toBeUndefined()
    publish(runtime, { referenceTabId: 'chat-slot-1' })
    expect(runtime.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]?.tabReference).toEqual({
      unifiedTabId: 'chat-slot-1',
      kind: 'chat',
      orcaSessionId: SESSION
    })
  })

  it('does not republish when the same authoritative reference arrives again', () => {
    const runtime = runtimeWith()
    publish(runtime, { referenceTabId: 'chat-slot-0' })
    const version = runtime.mobileSessionTabsByWorktree.get(WORKTREE)?.snapshotVersion
    publish(runtime, { referenceTabId: 'chat-slot-0' })
    expect(runtime.emitted).toHaveLength(1)
    expect(runtime.mobileSessionTabsByWorktree.get(WORKTREE)?.snapshotVersion).toBe(version)
  })

  it('never stamps a teammate rowId as a host slot', () => {
    const runtime = runtimeWith()
    publish(runtime, { rowId: 'teammate-row', tabId: 'chat-slot' })
    expect(runtime.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]?.tabReference).toBeUndefined()
  })

  it('recovers only an unambiguous layout slot', () => {
    const recover = (runtime: ReturnType<typeof runtimeWith>) =>
      projectVisibleStructuredSessionTabsBatch(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: recovery reads only the seeded runtime methods and snapshot map.
        runtime as unknown as Parameters<typeof projectVisibleStructuredSessionTabsBatch>[0],
        [{ sessionId: SESSION, workspaceId: WORKTREE, agent: 'codex' }],
        {
          getLocalSession: () => null,
          fallbackSavedOrder: () => undefined,
          reopenClosedTabs: () => {}
        }
      )
    const unique = runtimeWith()
    recover(unique)
    expect(unique.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]?.tabReference).toEqual({
      unifiedTabId: 'chat-slot-0',
      kind: 'chat',
      orcaSessionId: SESSION
    })
    const stale = runtimeWith(
      snapshot([
        {
          type: 'agent-session',
          id: `agent-session:${SESSION}`,
          title: 'Chat',
          sessionId: SESSION,
          agent: 'codex',
          isActive: false,
          tabReference: { unifiedTabId: 'old-slot', kind: 'chat', orcaSessionId: SESSION },
          tabReferenceSource: 'layout'
        }
      ])
    )
    const repaired = recover(stale)
    expect(repaired.referenceChangedWorktrees).toEqual(new Set([WORKTREE]))
    expect(stale.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]).toMatchObject({
      tabReference: { unifiedTabId: 'chat-slot-0', kind: 'chat', orcaSessionId: SESSION },
      tabReferenceSource: 'layout'
    })
    const ambiguous = runtimeWith()
    ambiguous.mainLayoutWorkspace = () => layoutWithSlots(2)
    recover(ambiguous)
    expect(
      ambiguous.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]?.tabReference
    ).toBeUndefined()
  })
})

describe('chat reference admission provenance', () => {
  function installHost(current: string | null, winner?: string) {
    const host = {
      getSessionTabId: () => current,
      setSessionTabVisibility: vi.fn(
        async (
          _id: string,
          _visible: boolean,
          _requested: string | undefined,
          options: { capture?: (id: string) => void }
        ) => {
          if (winner) {
            options.capture?.(winner)
          }
        }
      ),
      deps: { logger: { warn: vi.fn() } }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: admission reads only the tab visibility and logger methods seeded here.
    setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
    return host
  }

  it('does not attest the session-derived fallback without a provable layout slot', async () => {
    installHost(null)
    const admitted = await admitStructuredSessionTabPublication(
      { sessionId: SESSION },
      async () => {}
    )
    expect(admitted.referenceTabId).toBeUndefined()
    const runtime = runtimeWith()
    runtime.mainLayoutWorkspace = () => layoutWithSlots(0)
    runtime.mainLayoutTabOfRow = () => undefined
    publish(runtime, { tabId: admitted.tabId, referenceTabId: admitted.referenceTabId })
    expect(runtime.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]?.tabReference).toBeUndefined()
  })

  it.each([
    { winner: 'agent-chat-tab-v1-stored', expected: 'agent-chat-tab-v1-stored' },
    { winner: `agent-session:${SESSION}`, expected: undefined }
  ])('attests only a reopened stored winner: $winner', async ({ winner, expected }) => {
    installHost(winner, winner)
    const admitted = await admitStructuredSessionTabPublication(
      { sessionId: SESSION },
      async () => {}
    )
    expect(admitted.eligible()).toBe(true)
    expect(admitted.referenceTabId).toBe(expected)
  })

  it('carries a confirmed explicit create result through publication', async () => {
    installHost('reserved-slot', 'reserved-slot')
    const admitted = await admitStructuredSessionTabPublication(
      { sessionId: SESSION, tabId: 'reserved-slot' },
      async () => {}
    )
    expect(admitted.eligible()).toBe(true)
    expect(admitted.referenceTabId).toBe('reserved-slot')
    const runtime = runtimeWith()
    runtime.mainLayoutWorkspace = () => layoutWithSlots(0)
    runtime.mainLayoutTabOfRow = () => undefined
    publish(runtime, {
      tabId: admitted.tabId,
      referenceTabId: admitted.referenceTabId,
      eligible: admitted.eligible
    })
    expect(runtime.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]).toMatchObject({
      tabReference: { unifiedTabId: 'reserved-slot', kind: 'chat', orcaSessionId: SESSION },
      tabReferenceSource: 'admission'
    })
  })

  it('rejects and does not project an explicit create once it loses eligibility', async () => {
    for (const [current, winner] of [
      [null, undefined],
      [null, 'reserved-slot'],
      ['other-slot', 'reserved-slot']
    ] as const) {
      installHost(current, winner)
      const admitted = await admitStructuredSessionTabPublication(
        { sessionId: SESSION, tabId: 'reserved-slot' },
        async () => {}
      )
      expect(admitted.eligible()).toBe(false)
      const runtime = runtimeWith()
      runtime.mainLayoutWorkspace = () => layoutWithSlots(0)
      runtime.mainLayoutTabOfRow = () => undefined
      expect(() =>
        publish(runtime, {
          tabId: admitted.tabId,
          referenceTabId: admitted.referenceTabId,
          eligible: admitted.eligible
        })
      ).toThrow('Chat tab publication was superseded')
      expect(runtime.mobileSessionTabsByWorktree.get(WORKTREE)).toBeUndefined()
      expect(runtime.emitted).toHaveLength(0)
    }
  })
})

describe('chat reference provenance across layout changes', () => {
  function chatSnapshot(source: 'layout' | 'admission') {
    return snapshot([
      {
        type: 'agent-session',
        id: `agent-session:${SESSION}`,
        title: 'Chat',
        sessionId: SESSION,
        agent: 'codex',
        isActive: false,
        tabReference: { unifiedTabId: 'old-slot', kind: 'chat', orcaSessionId: SESSION },
        tabReferenceSource: source
      }
    ])
  }

  it('clears a layout-derived recovery reference when slots become ambiguous', () => {
    const runtime = runtimeWith(chatSnapshot('layout'))
    runtime.mainLayoutWorkspace = () => layoutWithSlots(2)
    const result = projectVisibleStructuredSessionTabsBatch(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: recovery reads only the seeded runtime methods and snapshot map.
      runtime as unknown as Parameters<typeof projectVisibleStructuredSessionTabsBatch>[0],
      [{ sessionId: SESSION, workspaceId: WORKTREE, agent: 'codex' }],
      {
        getLocalSession: () => null,
        fallbackSavedOrder: () => undefined,
        reopenClosedTabs: () => {}
      }
    )
    expect(result.referenceChangedWorktrees).toEqual(new Set([WORKTREE]))
    expect(runtime.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]?.tabReference).toBeUndefined()
  })

  it('keeps an admission-confirmed recovery reference when slots become ambiguous', () => {
    const runtime = runtimeWith(chatSnapshot('admission'))
    runtime.mainLayoutWorkspace = () => layoutWithSlots(2)
    projectVisibleStructuredSessionTabsBatch(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: recovery reads only the seeded runtime methods and snapshot map.
      runtime as unknown as Parameters<typeof projectVisibleStructuredSessionTabsBatch>[0],
      [{ sessionId: SESSION, workspaceId: WORKTREE, agent: 'codex' }],
      {
        getLocalSession: () => null,
        fallbackSavedOrder: () => undefined,
        reopenClosedTabs: () => {}
      }
    )
    expect(runtime.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]).toMatchObject({
      tabReference: { unifiedTabId: 'old-slot', kind: 'chat', orcaSessionId: SESSION },
      tabReferenceSource: 'admission'
    })
  })

  it('clears or preserves publication references according to provenance', () => {
    const layout = runtimeWith(chatSnapshot('layout'))
    layout.mainLayoutWorkspace = () => layoutWithSlots(2)
    publish(layout)
    expect(layout.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]?.tabReference).toBeUndefined()
    expect(layout.emitted).toHaveLength(1)

    const admitted = runtimeWith(chatSnapshot('admission'))
    admitted.mainLayoutWorkspace = () => layoutWithSlots(2)
    publish(admitted)
    expect(admitted.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]).toMatchObject({
      tabReference: { unifiedTabId: 'old-slot', kind: 'chat', orcaSessionId: SESSION },
      tabReferenceSource: 'admission'
    })
    expect(admitted.emitted).toHaveLength(0)
  })

  it('prefers the proven layout slot over a conflicting attested id', () => {
    const runtime = runtimeWith()
    runtime.mainLayoutTabOfRow = () => undefined
    publish(runtime, { referenceTabId: 'reserved-slot' })
    expect(runtime.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]).toMatchObject({
      tabReference: { unifiedTabId: 'chat-slot-0', kind: 'chat', orcaSessionId: SESSION },
      tabReferenceSource: 'layout'
    })
  })
})

describe('chat reference evidence and batch scope regressions', () => {
  it('keeps admission provenance when first publication has matching layout evidence', () => {
    const runtime = runtimeWith()
    publish(runtime, { referenceTabId: 'chat-slot-0' })
    expect(runtime.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]).toMatchObject({
      tabReference: { unifiedTabId: 'chat-slot-0', kind: 'chat', orcaSessionId: SESSION },
      tabReferenceSource: 'admission'
    })
    runtime.mainLayoutWorkspace = () => layoutWithSlots(2)
    publish(runtime)
    expect(runtime.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]).toMatchObject({
      tabReference: { unifiedTabId: 'chat-slot-0', kind: 'chat', orcaSessionId: SESSION },
      tabReferenceSource: 'admission'
    })
  })

  it('upgrades layout provenance when admission later confirms the same slot', () => {
    const runtime = runtimeWith()
    publish(runtime)
    expect(runtime.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]?.tabReferenceSource).toBe(
      'layout'
    )
    publish(runtime, { referenceTabId: 'chat-slot-0' })
    expect(runtime.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]?.tabReferenceSource).toBe(
      'admission'
    )
    runtime.mainLayoutWorkspace = () => layoutWithSlots(2)
    publish(runtime)
    expect(runtime.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]).toMatchObject({
      tabReference: { unifiedTabId: 'chat-slot-0', kind: 'chat', orcaSessionId: SESSION },
      tabReferenceSource: 'admission'
    })
  })

  it('does not clear a different session row outside the recovery batch', () => {
    const sessionB = 'sess-b'
    const runtime = runtimeWith(
      snapshot([
        {
          type: 'agent-session',
          id: `agent-session:${SESSION}`,
          title: 'A',
          sessionId: SESSION,
          agent: 'codex',
          isActive: false,
          tabReference: { unifiedTabId: 'slot-a', kind: 'chat', orcaSessionId: SESSION },
          tabReferenceSource: 'layout'
        },
        {
          type: 'agent-session',
          id: `agent-session:${sessionB}`,
          title: 'B',
          sessionId: sessionB,
          agent: 'codex',
          isActive: false,
          tabReference: { unifiedTabId: 'slot-b', kind: 'chat', orcaSessionId: sessionB },
          tabReferenceSource: 'layout'
        }
      ])
    )
    runtime.mainLayoutWorkspace = () => ({
      worktreeId: WORKTREE,
      groups: [],
      tabs: [
        {
          id: 'slot-a',
          kind: 'agent-session',
          entityId: SESSION,
          agentSessionAgent: 'codex',
          createdAt: 0,
          customTitle: null,
          color: null
        },
        {
          id: 'slot-b',
          kind: 'agent-session',
          entityId: sessionB,
          agentSessionAgent: 'codex',
          createdAt: 0,
          customTitle: null,
          color: null
        }
      ]
    })
    projectVisibleStructuredSessionTabsBatch(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: recovery reads only the seeded runtime methods and snapshot map.
      runtime as unknown as Parameters<typeof projectVisibleStructuredSessionTabsBatch>[0],
      [{ sessionId: SESSION, workspaceId: WORKTREE, agent: 'codex' }],
      {
        getLocalSession: () => null,
        fallbackSavedOrder: () => undefined,
        reopenClosedTabs: () => {}
      }
    )
    expect(runtime.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[1]).toMatchObject({
      tabReference: { unifiedTabId: 'slot-b', kind: 'chat', orcaSessionId: sessionB },
      tabReferenceSource: 'layout'
    })
  })

  it('requires slot and session match for reopened publication when layout lags', () => {
    const slotA = 'agent-chat-tab-v1-one'
    const slotB = 'agent-chat-tab-v1-two'
    const reopenedLayout = (entries: { id: string; sessionId: string }[]): WorkspaceLayout => ({
      worktreeId: WORKTREE,
      tabs: entries.map((entry) => ({
        id: entry.id,
        kind: 'agent-session' as const,
        entityId: entry.sessionId,
        agentSessionAgent: 'codex' as const,
        createdAt: 0,
        customTitle: null,
        color: null
      })),
      groups: [{ id: 'group', tabOrder: entries.map((entry) => entry.id) }]
    })
    const onlyA = reopenedLayout([{ id: slotA, sessionId: SESSION }])

    // Direct call with attested B while layout still only has A must keep B (admission), never A.
    expect(chatTabReferenceForPublication(onlyA, SESSION, slotB, undefined)).toEqual({
      reference: { unifiedTabId: slotB, kind: 'chat', orcaSessionId: SESSION },
      source: 'admission'
    })

    // Publication of reopened B without attested id while layout only has A stays hidden.
    const noAttest = runtimeWith()
    noAttest.mainLayoutWorkspace = () => onlyA
    noAttest.mainLayoutTabOfRow = () => undefined
    publish(noAttest, { tabId: slotB })
    expect(
      noAttest.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]?.tabReference
    ).toBeUndefined()

    // Conflicting stale attested id A must not attach to reopened row B.
    const staleAttest = runtimeWith()
    staleAttest.mainLayoutWorkspace = () => onlyA
    staleAttest.mainLayoutTabOfRow = () => undefined
    publish(staleAttest, { tabId: slotB, referenceTabId: slotA })
    expect(
      staleAttest.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]?.tabReference
    ).toBeUndefined()

    // Dual reopened layout [A, B] resolves B's own layout reference without attestation.
    const dual = runtimeWith()
    dual.mainLayoutWorkspace = () =>
      reopenedLayout([
        { id: slotA, sessionId: SESSION },
        { id: slotB, sessionId: SESSION }
      ])
    dual.mainLayoutTabOfRow = () => undefined
    publish(dual, { tabId: slotB })
    expect(dual.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]).toMatchObject({
      tabReference: { unifiedTabId: slotB, kind: 'chat', orcaSessionId: SESSION },
      tabReferenceSource: 'layout'
    })

    // Slot B owned by a different session must not match without attestation.
    const wrongSession = runtimeWith()
    wrongSession.mainLayoutWorkspace = () =>
      reopenedLayout([{ id: slotB, sessionId: 'other-session' }])
    wrongSession.mainLayoutTabOfRow = () => undefined
    publish(wrongSession, { tabId: slotB })
    expect(
      wrongSession.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]?.tabReference
    ).toBeUndefined()

    // Recovery must clear a mismatched admission reference on a reopened row.
    const cleaned = applyChatTabReference(
      {
        type: 'agent-session',
        id: slotB,
        title: 'Chat',
        sessionId: SESSION,
        agent: 'codex',
        isActive: false,
        tabReference: { unifiedTabId: slotA, kind: 'chat', orcaSessionId: SESSION },
        tabReferenceSource: 'admission'
      },
      undefined
    )
    expect(cleaned.tabReference).toBeUndefined()
    expect(cleaned.tabReferenceSource).toBeUndefined()
  })
})
