import { describe, expect, it } from 'vitest'
import { EditorViewRecord } from '../../../../../../shared/rpc-contract/workspace-layout/workspace-layout-editor-file-params'
import { restoresSavedContentTab } from '../../../../../../shared/workspace-layout/editor-tabs/saved-editor-tab-restore'
import type { OpenFile } from '../types/open-file'
import { editorTabContent } from './editor-tab-open-through-layout-owner'

describe('agent reply snapshots', () => {
  it('publishes only tab metadata and drops the tab when the live view is gone', () => {
    const reply: OpenFile = {
      id: 'agent-reply::example',
      filePath: 'agent-reply::example',
      relativePath: 'Agent reply',
      worktreeId: 'workspace',
      language: 'markdown',
      mode: 'agent-reply',
      isDirty: false,
      readOnly: true,
      agentReplyMarkdown: 'Private reply from the renderer',
      agentReplyLinkContext: {
        worktreeId: 'workspace',
        worktreePath: '/workspace',
        pathBase: '/workspace/private-chat-directory',
        runtimeEnvironmentId: 'reply-host',
        sourceTabId: 'chat-tab'
      }
    }

    const content = editorTabContent(reply)
    expect(EditorViewRecord.safeParse(content.view).success).toBe(true)
    expect(content).toEqual({
      view: {
        view: { mode: 'agent-reply' },
        file: {
          filePath: 'agent-reply::example',
          relativePath: 'Agent reply',
          worktreeId: 'workspace',
          language: 'markdown',
          readOnly: true
        }
      }
    })
    const tab = { contentType: 'editor', entityId: reply.id } as const
    expect(restoresSavedContentTab(tab, new Set(), () => true)).toBe(true)
    expect(restoresSavedContentTab(tab, new Set(), () => false)).toBe(false)
  })
})
