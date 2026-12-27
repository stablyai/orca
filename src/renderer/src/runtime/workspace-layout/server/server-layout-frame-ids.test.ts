import { afterEach, describe, expect, it } from 'vitest'
import { createServerLayoutFrameTranslator } from './server-layout-frame-ids'

import {
  ENV,
  LEAF_ID,
  WT,
  serverLayout,
  serverTerminalTab
} from './testing/server-layout-frames.test-fixture'

describe('server layout apply routing', () => {
  let stopRoute: (() => void) | null = null
  afterEach(() => {
    stopRoute?.()
    stopRoute = null
  })

  it('strips one-shot browser pages and unsaved texts only after the snapshot workspace has been flushed', () => {
    const translator = createServerLayoutFrameTranslator(ENV)
    const base = serverLayout([serverTerminalTab('host-tab-1', LEAF_ID, 'server-pty-1')])
    const page = {
      id: 'p-1',
      workspaceId: 'br-1',
      worktreeId: WT,
      url: 'about:blank',
      title: 'report.html',
      loading: false,
      faviconUrl: null,
      canGoBack: false,
      canGoForward: false,
      loadError: null,
      createdAt: 1,
      browserRuntimeEnvironmentId: null
    }
    translator.translate({
      type: 'snapshot',
      epoch: 'ep-pages',
      seq: 1,
      workspaces: [
        {
          key: WT,
          layout: {
            ...base,
            browserPagesByWorkspace: { 'br-1': [page] },
            editorDrafts: { '/a.txt': { dirtyDraftContent: 'text' } }
          }
        }
      ]
    })
    const deltaWith = (seq: number, customTitle: string, withWorkspace = false) =>
      translator.translate({
        type: 'records',
        epoch: 'ep-pages',
        seq,
        workspaces: [
          {
            key: WT,
            change: 'records',
            ...(withWorkspace ? { workspace: { worktreeId: WT, groups: base.groups } } : {}),
            tabs: { set: [{ ...base.tabs[0]!, customTitle }] }
          }
        ]
      })
    deltaWith(2, 'Before Flush', true)
    expect(translator.serverLayout(WT)?.browserPagesByWorkspace?.['br-1']).toEqual([page])
    expect(translator.serverLayout(WT)?.editorDrafts).toBeDefined()
    translator.markHydrated([WT])
    const delta = deltaWith(3, 'After Flush')
    const ws = delta.type === 'records' ? delta.workspaces[0] : undefined
    expect(ws?.change === 'records' && ws.workspace?.browserPagesByWorkspace).toBeUndefined()
    expect(translator.serverLayout(WT)?.browserPagesByWorkspace).toBeUndefined()
    expect(translator.serverLayout(WT)?.editorDrafts).toBeUndefined()
  })
})
