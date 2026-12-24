import { expect, it } from 'vitest'
import { createEditorTabsStore } from '../editor-slice-test-harness'
import { captureEditorOpenLinkIntent } from './editor-open-target-group'
import type { BrowserLinkOpenAs } from '../../../../../../shared/browser/navigation/browser-link-opening-settings'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'

// Chat, bot item and terminal file links all reach the editor through openFileForLink with the source tab's intent.
type Neighbor = 'none' | 'other-file' | 'same-file' | 'same-file-hidden'

async function openLink(
  placement: BrowserLinkOpenAs | undefined,
  neighbor: Neighbor = 'none'
): Promise<{
  groupCount: number
  sourceGroupId: string
  neighborGroupId: string | undefined
  editorGroupId: string | undefined
}> {
  const store = createEditorTabsStore()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the placement resolver reads only this field.
  store.setState({ settings: { openLinksInAppPlacement: placement } as GlobalSettings })
  const source = store.getState().createUnifiedTab('wt-1', 'terminal', {
    entityId: 'term-1',
    label: 'Agent'
  })
  const neighborTab =
    neighbor === 'none'
      ? undefined
      : store.getState().createUnifiedTab('wt-1', 'editor', {
          entityId: neighbor === 'other-file' ? '/repo/docs/other.md' : '/repo/docs/notes.md',
          label: 'neighbor',
          split: { sourceGroupId: source.groupId, splitDirection: 'right', activate: false }
        })
  if (neighbor === 'same-file-hidden' && neighborTab) {
    store.getState().createUnifiedTab('wt-1', 'editor', {
      entityId: '/repo/docs/other.md',
      label: 'other.md',
      targetGroupId: neighborTab.groupId
    })
  }
  const intent = captureEditorOpenLinkIntent(store.getState(), 'wt-1', source.id)
  expect(intent).not.toBeNull()
  const opened = await store.getState().openFileForLink(
    {
      filePath: '/repo/docs/notes.md',
      relativePath: 'docs/notes.md',
      worktreeId: 'wt-1',
      language: 'markdown',
      mode: 'edit'
    },
    undefined,
    intent
  )
  return {
    groupCount: store.getState().groupsByWorktree['wt-1']?.length ?? 0,
    sourceGroupId: source.groupId,
    neighborGroupId: neighborTab?.groupId,
    editorGroupId: opened?.groupId
  }
}

it('splits beside the source pane by default and with Split', async () => {
  for (const placement of [undefined, 'split'] as const) {
    const result = await openLink(placement)
    expect(result.groupCount).toBe(2)
    expect(result.editorGroupId).toBeDefined()
    expect(result.editorGroupId).not.toBe(result.sourceGroupId)
  }
})

it('opens as a tab in the source pane with Tab', async () => {
  const result = await openLink('tab')
  expect(result.groupCount).toBe(1)
  expect(result.editorGroupId).toBe(result.sourceGroupId)
})

it('Split reuses a neighbor editor pane; Tab stays in the source pane', async () => {
  const split = await openLink('split', 'other-file')
  expect(split.groupCount).toBe(2)
  expect(split.neighborGroupId).not.toBe(split.sourceGroupId)
  expect(split.editorGroupId).toBe(split.neighborGroupId)

  const tab = await openLink('tab', 'other-file')
  expect(tab.groupCount).toBe(2)
  expect(tab.editorGroupId).toBe(tab.sourceGroupId)
})

it('Tab reuses a neighbor pane that already has the file, even as a background tab', async () => {
  for (const neighbor of ['same-file', 'same-file-hidden'] as const) {
    const result = await openLink('tab', neighbor)
    expect(result.groupCount).toBe(2)
    expect(result.editorGroupId).toBe(result.neighborGroupId)
  }
})
