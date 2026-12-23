import { recoverChatTabReferences } from '../../main/runtime/session-tabs/chat/structured-session-chat-tab-reference'
import { describe, expect, it } from 'vitest'
import {
  build,
  testContext,
  WS
} from '../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import type { WorkspaceLayoutModel } from '../../shared/workspace-layout/workspace-layout-model'
import { ownedEditorFileId } from '../../shared/workspace-session/workspace-session-pane-ownership'
import { projectSessionTabs } from '../../shared/workspace-layout/old-client/old-client-session-tabs-projection'
import {
  createSessionTabsTabDeltaDecoder,
  createSessionTabsTabDeltaEncoder
} from '../../shared/remote-runtime/session-graph/session-tabs-tab-delta'
import { SESSION_TABS_TAB_DELTA_RUNTIME_CAPABILITY } from '../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import { formatTabReference } from '../../shared/tab-reference/tab-reference'
import {
  resolveTerminalReference,
  chatSessionForTabId,
  normalizeBrowserPageReference
} from './copied-tab-reference'

const view = { groups: {}, panes: {}, editorDrafts: {} }
const facts = { tabLabels: {}, terminalRows: {}, browserTabs: {} }

function modelWithTabs(): { model: WorkspaceLayoutModel; ids: string[] } {
  const ctx = testContext()
  const created = build(ctx, [
    { type: 'createTerminalTab', workspace: WS },
    {
      type: 'openEditorTab',
      workspace: WS,
      fileId: '/repo/a.ts',
      contentType: 'editor',
      file: { filePath: '/repo/a.ts', relativePath: 'a.ts', language: 'typescript' }
    },
    { type: 'openBrowserTab', workspace: WS },
    { type: 'openAgentSessionTab', workspace: WS, sessionId: 'sess-1', agent: 'codex' }
  ])
  const ids = created.results.map((result) => result.tabId!)
  const split = build(
    ctx,
    [
      {
        type: 'splitPane',
        workspace: WS,
        tabId: ids[0]!,
        leafId: created.results[0]!.leafId!,
        direction: 'vertical'
      }
    ],
    created.model
  )
  const workspace = split.model.workspaces[WS]!
  const terminal = workspace.tabs.find((tab) => tab.id === ids[0])!
  const editor = workspace.tabs.find((tab) => tab.id === ids[1])!
  const chat = workspace.tabs.find((tab) => tab.id === ids[3])!
  const group = workspace.groups.find((entry) => entry.tabOrder.includes(terminal.id))!
  const withIds: WorkspaceLayoutModel = {
    ...split.model,
    workspaces: {
      [WS]: {
        ...workspace,
        tabs: [
          {
            ...terminal,
            id: '11111111-1111-4111-8111-111111111111',
            entityId: '22222222-2222-4222-8222-222222222222'
          },
          { ...editor, id: 'editor-U-1' },
          { ...editor, id: 'editor-U-2' },
          {
            ...workspace.tabs.find((tab) => tab.id === ids[2])!,
            id: '55555555-5555-4555-8555-555555555555'
          },
          { ...chat, id: 'agent-chat-tab-v1-one' },
          { ...chat, id: 'agent-chat-tab-v1-two' }
        ],
        groups: [
          {
            ...group,
            tabOrder: [
              '11111111-1111-4111-8111-111111111111',
              'editor-U-1',
              'editor-U-2',
              '55555555-5555-4555-8555-555555555555',
              'agent-chat-tab-v1-one',
              'agent-chat-tab-v1-two'
            ]
          }
        ]
      }
    }
  }
  return { model: withIds, ids }
}

function decode(projected: ReturnType<typeof projectSessionTabs>) {
  const encoder = createSessionTabsTabDeltaEncoder([SESSION_TABS_TAB_DELTA_RUNTIME_CAPABILITY])
  const decoder = createSessionTabsTabDeltaDecoder()
  const snapshot = { ...projected, publicationEpoch: 'epoch', snapshotVersion: 1 }
  const wire = (value: unknown) => JSON.parse(JSON.stringify(value))
  const first = decoder.decode(wire({ type: 'snapshot', ...encoder.full(snapshot) }))
  expect(first.ok).toBe(true)
  if (!first.ok) {
    throw new Error('decode failed')
  }
  const update = decoder.decode(
    wire({ type: 'updated', ...encoder.update({ ...snapshot, snapshotVersion: 2 }) })
  )
  expect(update.ok).toBe(true)
  if (!update.ok) {
    throw new Error('decode failed')
  }
  return update.result
}

describe('production mobile tab reference round-trip', () => {
  it('preserves U != T for both leaves and distinguishes same-path editors through real delta decoding', async () => {
    const { model } = modelWithTabs()
    const projected = projectSessionTabs(WS, model.workspaces[WS]!, view, facts, false)
    const decoded = decode(projected)
    if (!isProjectedSessionTabs(decoded)) {
      throw new Error('decoded frame is not a session tabs snapshot')
    }
    const terminals = decoded.tabs.filter((tab) => tab.type === 'terminal')
    expect(terminals).toHaveLength(2)
    expect(terminals.map((tab) => formatTabReference(tab.tabReference!))).toEqual([
      'orcaTabId: 11111111-1111-4111-8111-111111111111\ntabKind: terminal\nterminalTabId: 22222222-2222-4222-8222-222222222222',
      'orcaTabId: 11111111-1111-4111-8111-111111111111\ntabKind: terminal\nterminalTabId: 22222222-2222-4222-8222-222222222222'
    ])
    const editors = decoded.tabs.filter((tab) => tab.type === 'file')
    expect(editors.map((tab) => tab.tabReference?.unifiedTabId)).toEqual([
      'editor-U-1',
      'editor-U-2'
    ])
    const terminalText = formatTabReference(terminals[0]!.tabReference!)
    expect(terminalText.split('\n')[0]).toBe('orcaTabId: 11111111-1111-4111-8111-111111111111')
    /* oxlint-disable typescript/consistent-type-assertions -- SAFETY: this parser test client implements only the inventory call the resolver makes. */
    await expect(
      resolveTerminalReference(
        {
          call: async () => ({
            result: {
              snapshots: [
                {
                  worktree: WS,
                  tabs: [
                    {
                      type: 'terminal',
                      id: 'leaf-a',
                      parentTabId: '22222222-2222-4222-8222-222222222222',
                      terminal: 'pty-a'
                    }
                  ]
                }
              ]
            }
          })
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this parser test client implements only the inventory call the resolver makes.
        } as never,
        terminalText
      )
    ).resolves.toBe('pty-a')
    /* oxlint-enable typescript/consistent-type-assertions */
    const chat = decoded.tabs.find((tab) => tab.type === 'agent-session')!
    const chatText = formatTabReference(chat.tabReference!)
    expect(chatText).toBe('orcaTabId: agent-chat-tab-v1-one\ntabKind: chat\norcaSessionId: sess-1')
    expect(chatSessionForTabId(chatText)).toBe('sess-1')
    expect(
      normalizeBrowserPageReference(
        formatTabReference(decoded.tabs.find((tab) => tab.type === 'browser')!.tabReference!)
      )
    ).toBe(idsBrowser(model))
  })

  it('recovers distinct reopened slots sharing one session without losing either reference', () => {
    const { model } = modelWithTabs()
    const workspace = model.workspaces[WS]!
    const projected = projectSessionTabs(WS, workspace, view, facts, false)
    const chats = projected.tabs.filter((tab) => tab.type === 'agent-session')
    const recovered = recoverChatTabReferences(
      chats,
      workspace,
      new Map(chats.map((tab) => [tab.id, tab]))
    )
    expect(recovered.changed).toBe(false)
    expect(recovered.tabs.map((tab) => tab.tabReference?.unifiedTabId)).toEqual([
      'agent-chat-tab-v1-one',
      'agent-chat-tab-v1-two'
    ])
  })

  it('formats Windows local paths but not Windows SSH POSIX paths or web clients', () => {
    const { model } = modelWithTabs()
    const workspace = model.workspaces[WS]!
    const windowsFile = {
      ...workspace.editorFiles![0]!,
      filePath: 'C:/repo/a.ts',
      relativePath: 'a.ts'
    }
    const windowsModel: WorkspaceLayoutModel = {
      ...model,
      workspaces: {
        [WS]: {
          ...workspace,
          tabs: workspace.tabs.map((tab) =>
            tab.kind === 'editor'
              ? { ...tab, entityId: ownedEditorFileId('C:/repo/a.ts', WS, undefined) }
              : tab
          ),
          editorFiles: [windowsFile]
        }
      }
    }
    const project = (
      source: WorkspaceLayoutModel,
      options?: { platform?: string; webClient?: boolean }
    ) =>
      projectSessionTabs(
        WS,
        source.workspaces[WS]!,
        view,
        facts,
        false,
        undefined,
        undefined,
        options
      ).tabs.find((tab) => tab.type === 'file')!
    expect(project(windowsModel, { platform: 'win32' }).tabReference?.filePath).toBe(
      'C:\\repo\\a.ts'
    )
    expect(
      project(windowsModel, { platform: 'win32', webClient: true }).tabReference?.filePath
    ).toBe('C:/repo/a.ts')
    expect(project(model, { platform: 'win32' }).tabReference?.filePath).toBe('/repo/a.ts')
    const remoteFile = { ...windowsFile, runtimeEnvironmentId: 'runtime:server' }
    expect(
      project(
        {
          ...windowsModel,
          workspaces: {
            [WS]: {
              ...windowsModel.workspaces[WS]!,
              tabs: windowsModel.workspaces[WS]!.tabs.map((tab) =>
                tab.kind === 'editor'
                  ? { ...tab, entityId: ownedEditorFileId('C:/repo/a.ts', WS, 'runtime:server') }
                  : tab
              ),
              editorFiles: [remoteFile]
            }
          }
        },
        { platform: 'win32' }
      ).tabReference?.filePath
    ).toBe('C:/repo/a.ts')
  })
})

function idsBrowser(model: WorkspaceLayoutModel): string {
  return model.workspaces[WS]!.tabs.find((tab) => tab.kind === 'browser')!.id
}

function isProjectedSessionTabs(value: unknown): value is ReturnType<typeof projectSessionTabs> {
  return typeof value === 'object' && value !== null && 'tabs' in value && Array.isArray(value.tabs)
}
