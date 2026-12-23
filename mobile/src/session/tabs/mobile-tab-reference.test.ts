import { describe, expect, it } from 'vitest'
import { formatTabReference } from '../../../../src/shared/tab-reference/tab-reference'
import { mobileSessionTabsEqual } from '../../terminal/session/inventory/mobile-terminal-records'
import { orphanedMarkdownDraftTabs } from '../../files/session-documents/orphaned-markdown-draft-tabs'
import { resolveMobileSessionHeaderMenu } from '../mobile-header-menu-target'
import { mobileTabReference } from './mobile-tab-reference'
import type { MobileSessionTab } from './mobile-session-tabs'
import {
  copyMobileTabReference,
  prepareMobileTabReferenceWrite
} from './mobile-tab-reference-write'

const terminal: MobileSessionTab = {
  type: 'terminal',
  id: 'terminal-entity::leaf-a',
  title: 'Terminal',
  terminal: 'pty-a',
  isActive: true,
  tabReference: { unifiedTabId: 'layout-tab', kind: 'terminal', terminalTabId: 'terminal-entity' }
}

describe('mobileTabReference', () => {
  it('uses the host U and T for every split leaf, never the row id or PTY', () => {
    const otherLeaf: MobileSessionTab = {
      ...terminal,
      id: 'terminal-entity::leaf-b',
      terminal: 'pty-b'
    }
    expect(formatTabReference(mobileTabReference(terminal)!)).toBe(
      'orcaTabId: layout-tab\ntabKind: terminal\nterminalTabId: terminal-entity'
    )
    expect(mobileTabReference(otherLeaf)).toEqual(mobileTabReference(terminal))
  })

  it('does not fall back to parentTabId for an old host', () => {
    expect(
      mobileTabReference({ ...terminal, parentTabId: 'terminal-entity', tabReference: undefined })
    ).toBeNull()
  })

  it('requires the real chat slot and Orca session, not a session-derived alias', () => {
    const chat: MobileSessionTab = {
      type: 'agent-session',
      id: 'agent-session:sess-1',
      title: 'Chat',
      sessionId: 'sess-1',
      agent: 'codex',
      isActive: true,
      tabReference: {
        unifiedTabId: 'agent-chat-tab-v1-random',
        kind: 'chat',
        orcaSessionId: 'sess-1'
      }
    }
    expect(formatTabReference(mobileTabReference(chat)!)).toBe(
      'orcaTabId: agent-chat-tab-v1-random\ntabKind: chat\norcaSessionId: sess-1'
    )
    expect(mobileTabReference({ ...chat, tabReference: undefined })).toBeNull()
    expect(
      mobileTabReference({
        ...chat,
        tabReference: { unifiedTabId: 'structured-agent-session-sess-1', kind: 'chat' }
      })
    ).toBeNull()
  })

  it('consumes host-formatted editor paths and target-runtime browser ids', () => {
    expect(
      mobileTabReference({
        type: 'file',
        id: 'editor-a',
        title: 'a.ts',
        filePath: 'C:/repo/a.ts',
        relativePath: 'a.ts',
        isDirty: false,
        isActive: true,
        tabReference: { unifiedTabId: 'editor-a', kind: 'editor', filePath: 'C:\\repo\\a.ts' }
      })
    ).toEqual({ unifiedTabId: 'editor-a', kind: 'editor', filePath: 'C:\\repo\\a.ts' })
    expect(
      mobileTabReference({
        type: 'browser',
        id: 'browser-a',
        title: 'Browser',
        browserWorkspaceId: 'browser-workspace',
        browserPageId: 'mirror',
        url: 'about:blank',
        loading: false,
        canGoBack: false,
        canGoForward: false,
        isActive: true,
        tabReference: { unifiedTabId: 'browser-a', kind: 'browser', browserPageId: 'remote' }
      })
    ).toEqual({ unifiedTabId: 'browser-a', kind: 'browser', browserPageId: 'remote' })
  })

  it('rejects malformed or mismatched references', () => {
    expect(
      mobileTabReference({ ...terminal, tabReference: { unifiedTabId: '', kind: 'terminal' } })
    ).toBeNull()
    expect(
      mobileTabReference({
        ...terminal,
        tabReference: { unifiedTabId: 'u', kind: 'chat', orcaSessionId: 's' }
      })
    ).toBeNull()
    expect(
      mobileTabReference({ type: 'file', id: 'phone-diff', tabReference: undefined })
    ).toBeNull()
  })

  it('revalidates the committed scope and the same menu opening at click time', () => {
    const openTarget = {}
    const headerMoreActionsTargetRef: { current: object | null } = { current: openTarget }
    const input = {
      scopeKeyRef: { current: 'host\0ssh:server\0wt' },
      headerMoreActionsTargetRef,
      sessionTabsRef: { current: [terminal] },
      activeSessionTabIdRef: { current: terminal.id }
    }
    const target = { scopeKey: input.scopeKeyRef.current, tabId: terminal.id, openTarget }
    expect(prepareMobileTabReferenceWrite(input, target, true)).toBe(
      'orcaTabId: layout-tab\ntabKind: terminal\nterminalTabId: terminal-entity'
    )
    input.scopeKeyRef.current = 'host\0ssh:other\0wt'
    expect(prepareMobileTabReferenceWrite(input, target, true)).toBeNull()
    input.scopeKeyRef.current = target.scopeKey
    input.headerMoreActionsTargetRef.current = {}
    expect(prepareMobileTabReferenceWrite(input, target, true)).toBeNull()
    input.headerMoreActionsTargetRef.current = null
    expect(prepareMobileTabReferenceWrite(input, target, true)).toBeNull()
    input.headerMoreActionsTargetRef.current = openTarget
    input.activeSessionTabIdRef.current = 'another-tab'
    expect(prepareMobileTabReferenceWrite(input, target, true)).toBeNull()
    expect(prepareMobileTabReferenceWrite(input, target, false)).not.toBeNull()
    input.sessionTabsRef.current = []
    expect(prepareMobileTabReferenceWrite(input, target, false)).toBeNull()
  })

  it('never writes from a retained handler after a host switch or menu reopen', async () => {
    const openTarget = {}
    const headerMoreActionsTargetRef: { current: object | null } = { current: openTarget }
    const input = {
      scopeKeyRef: { current: 'host\0ssh:server\0wt' },
      headerMoreActionsTargetRef,
      sessionTabsRef: { current: [terminal] },
      activeSessionTabIdRef: { current: terminal.id }
    }
    const target = { scopeKey: input.scopeKeyRef.current, tabId: terminal.id, openTarget }
    const writes: string[] = []
    const retainedHandler = () =>
      copyMobileTabReference(
        input,
        target,
        true,
        async (text) => {
          writes.push(text)
        },
        () => {},
        () => {}
      )
    await retainedHandler()
    expect(writes).toHaveLength(1)
    writes.length = 0
    input.scopeKeyRef.current = 'host\0ssh:other\0wt'
    await retainedHandler()
    expect(writes).toEqual([])
    input.scopeKeyRef.current = target.scopeKey
    input.headerMoreActionsTargetRef.current = {}
    await retainedHandler()
    expect(writes).toEqual([])
  })

  it('treats a reference-only update as a tab change', () => {
    const oldHost: MobileSessionTab = { ...terminal, tabReference: undefined }
    expect(mobileSessionTabsEqual([oldHost], [terminal])).toBe(false)
    const changed: MobileSessionTab = {
      ...terminal,
      tabReference: { ...terminal.tabReference!, terminalTabId: 'new-entity' }
    }
    expect(mobileSessionTabsEqual([terminal], [changed])).toBe(false)
    expect(mobileSessionTabsEqual([terminal], [{ ...terminal }])).toBe(true)
  })

  it('strips tab references from orphaned dirty markdown drafts after desktop close while keeping the draft reachable', () => {
    const markdownTab: MobileSessionTab = {
      type: 'markdown',
      id: 'md-tab-1',
      title: 'notes.md',
      filePath: '/repo/notes.md',
      relativePath: 'notes.md',
      documentVersion: 'v1',
      isDirty: true,
      isActive: true,
      tabReference: { unifiedTabId: 'md-tab-1', kind: 'editor', filePath: '/repo/notes.md' },
      tabReferenceSource: 'layout'
    }
    const docs = new Map([
      [
        'md-tab-1',
        {
          status: 'ready' as const,
          content: 'saved',
          localContent: 'unsaved local edit',
          baseVersion: 'v1',
          isDirty: true,
          editable: true
        }
      ]
    ])
    const openTarget = {}
    const scopeKey = 'host\0local\0wt'
    const sessionTabs: MobileSessionTab[] = [markdownTab]
    const menuInput = {
      scopeKeyRef: { current: scopeKey },
      headerMoreActionsTargetRef: { current: openTarget },
      sessionTabsRef: { current: sessionTabs },
      activeSessionTabIdRef: { current: 'md-tab-1' }
    }
    const target = { scopeKey, tabId: 'md-tab-1', openTarget }

    // Before desktop closes the tab, the menu resolves it and can copy the reference.
    expect(
      resolveMobileSessionHeaderMenu({
        target: { scopeKey, tabId: 'md-tab-1' },
        scopeKey,
        activeSessionTabId: 'md-tab-1',
        sessionTabs: [markdownTab]
      }).visible
    ).toBe(true)
    expect(prepareMobileTabReferenceWrite(menuInput, target, true)).toBe(
      'orcaTabId: md-tab-1\ntabKind: editor\nfilePath: /repo/notes.md'
    )

    // After desktop closes the tab, the orphaned dirty draft stays reachable but cannot copy the closed tab id.
    const orphaned = orphanedMarkdownDraftTabs([], [markdownTab], docs, 'md-tab-1')
    expect(orphaned).toHaveLength(1)
    expect(orphaned[0]).toMatchObject({
      id: 'md-tab-1',
      title: 'notes.md',
      isDirty: true,
      isActive: true
    })
    expect(orphaned[0]?.tabReference).toBeUndefined()
    expect(orphaned[0]?.tabReferenceSource).toBeUndefined()
    expect(docs.get('md-tab-1')?.localContent).toBe('unsaved local edit')

    menuInput.sessionTabsRef.current = orphaned
    expect(mobileTabReference(orphaned[0]!)).toBeNull()
    expect(prepareMobileTabReferenceWrite(menuInput, target, true)).toBeNull()
    expect(mobileSessionTabsEqual([markdownTab], orphaned)).toBe(false)
  })
})
