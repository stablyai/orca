import { Schema } from '@tiptap/pm/model'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import { afterEach, describe, expect, it } from 'vitest'
import {
  diffEditorImageReferences,
  nativeChatImageRowIds,
  removeImageReferenceTransaction,
  removeImageWithReferences,
  syncEditorImageReferences
} from './native-chat-composer-image-references'
import {
  clearStashedImageAttachments,
  hasStashedImageAttachment,
  stageSettledImageDraftFile
} from './native-chat-removed-image-stash'
import { hasNativeChatStagedFiles } from '../../drafts/native-chat-draft-attachment-staging'
import { IMAGE_REFERENCE_NODE } from './native-chat-prompt-document-text'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '../../drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '../../drafts/native-chat-draft-reset'
import {
  addNativeChatPendingAttachment,
  nativeChatPendingAttachmentSnapshot,
  settleNativeChatPendingAttachment
} from '../../attachments/chips/native-chat-pending-attachment-cache'
import { pendingClipboardImages } from '../../attachments/chips/native-chat-pending-attachment-scopes'

const schema = new Schema({
  nodes: {
    doc: { content: 'paragraph+' },
    paragraph: { content: 'inline*' },
    text: { group: 'inline' },
    [IMAGE_REFERENCE_NODE]: {
      group: 'inline',
      inline: true,
      atom: true,
      attrs: { attachmentId: { default: '' } }
    }
  }
})

const pill = (id: string) => schema.nodes[IMAGE_REFERENCE_NODE].create({ attachmentId: id })

function stateWith(ids: readonly string[]): EditorState {
  const children = ids.flatMap((id, index) =>
    index === 0 ? [pill(id)] : [schema.text(' '), pill(id)]
  )
  return EditorState.create({
    schema,
    doc: schema.node('doc', null, [schema.node('paragraph', null, children)])
  })
}

const scopes: string[] = []
function trackScope(scope: string): string {
  scopes.push(scope)
  return scope
}

afterEach(() => {
  for (const scope of scopes.splice(0)) {
    clearStashedImageAttachments(scope)
  }
  clearNativeChatComposerDraftsForTests()
  pendingClipboardImages.clear()
})

describe('editor image reference sync', () => {
  it('detects last-pill removal and restorable re-insertion while ignoring selection moves, duplicates, and thumbnail-close transactions', () => {
    const duplicate = stateWith(['img-1', 'img-1'])
    const selectionOnly = duplicate.tr.setSelection(TextSelection.atEnd(duplicate.doc))
    expect(diffEditorImageReferences(selectionOnly, selectionOnly.doc, ['img-1'])).toEqual({
      removed: [],
      restored: []
    })

    const deleteFirst = duplicate.tr.delete(1, 3)
    expect(diffEditorImageReferences(deleteFirst, deleteFirst.doc, ['img-1'])).toEqual({
      removed: [],
      restored: []
    })

    const sole = duplicate.apply(deleteFirst)
    const closeTr = removeImageReferenceTransaction(sole, 'img-1')
    expect(diffEditorImageReferences(closeTr, closeTr.doc, ['img-1'])).toEqual({
      removed: [],
      restored: []
    })

    const deleteLast = sole.tr.delete(1, 2)
    expect(diffEditorImageReferences(deleteLast, deleteLast.doc, ['img-1'])).toEqual({
      removed: ['img-1'],
      restored: []
    })

    const empty = sole.apply(deleteLast)
    const reinsert = empty.tr.insert(1, pill('img-1'))
    expect(diffEditorImageReferences(reinsert, reinsert.doc, [], new Set(['img-1']))).toEqual({
      removed: [],
      restored: ['img-1']
    })
    expect(diffEditorImageReferences(reinsert, reinsert.doc, [], new Set())).toEqual({
      removed: [],
      restored: []
    })
  })

  it('stashes and restores settled images across pill deletion and Undo/Cut->Paste, but never resurrects explicit thumbnail removals or cleared drafts', () => {
    const scope = trackScope('scope-settled-stash')
    updateNativeChatComposerDraft(
      scope,
      {
        text: '',
        images: [
          { id: 'img-1', path: '/tmp/img-1.png' },
          { id: 'img-2', path: '/tmp/img-2.png' },
          { id: 'img-3', path: '/tmp/img-3.png' }
        ]
      },
      'immediate'
    )

    // Deleting adjacent pills together and undoing restores neighbors before dependents ([img-1, img-2, img-3]).
    let state = stateWith(['img-1', 'img-2', 'img-3'])
    const deletePair = state.tr.delete(1, 5)
    state = state.apply(deletePair)
    syncEditorImageReferences(scope, deletePair, state.doc)
    expect(readNativeChatComposerDraft(scope).images.map(({ id }) => id)).toEqual(['img-3'])

    const restorePair = state.tr.insert(1, [
      pill('img-1'),
      schema.text(' '),
      pill('img-2'),
      schema.text(' ')
    ])
    state = state.apply(restorePair)
    syncEditorImageReferences(scope, restorePair, state.doc)
    expect(readNativeChatComposerDraft(scope).images.map(({ id }) => id)).toEqual([
      'img-1',
      'img-2',
      'img-3'
    ])

    // Explicit thumbnail × permanently deletes img-1 so pasting/restoring its pill will not revive it.
    removeImageWithReferences(scope, null, 'img-1')
    const dropFirst = state.tr.delete(1, 3)
    state = state.apply(dropFirst)
    const tryRevive = state.tr.insert(1, pill('img-1'))
    state = state.apply(tryRevive)
    syncEditorImageReferences(scope, tryRevive, state.doc)
    expect(readNativeChatComposerDraft(scope).images.map(({ id }) => id)).toEqual([
      'img-2',
      'img-3'
    ])

    // Clearing the stash (send/clear/unmount) prevents subsequent resurrection of remaining images.
    const deleteRemaining = state.tr.delete(1, state.doc.content.size - 1)
    state = state.apply(deleteRemaining)
    syncEditorImageReferences(scope, deleteRemaining, state.doc)
    expect(readNativeChatComposerDraft(scope).images).toEqual([])
    clearStashedImageAttachments(scope)
    const reviveAfterClear = state.tr.insert(1, pill('img-2'))
    state = state.apply(reviveAfterClear)
    syncEditorImageReferences(scope, reviveAfterClear, state.doc)
    expect(readNativeChatComposerDraft(scope).images).toEqual([])
  })

  it('preserves pending image order on undo, settles stashed saves without draft ownership, and cancels on discard', () => {
    const scope = trackScope('scope-pending-stash')
    addNativeChatPendingAttachment(scope, { id: 'p1', path: '', pending: true })
    addNativeChatPendingAttachment(scope, { id: 'p2', path: '', pending: true })
    addNativeChatPendingAttachment(scope, { id: 'p3', path: '', pending: true })
    pendingClipboardImages.set('p1', 'pending')
    pendingClipboardImages.set('p2', 'pending')
    pendingClipboardImages.set('p3', 'pending')

    // Deleting p1 and undoing before save preserves [p1, p2, p3] order even if p2 settles first.
    let state = stateWith(['p1', 'p2', 'p3'])
    const deleteP1 = state.tr.delete(1, 3)
    state = state.apply(deleteP1)
    syncEditorImageReferences(scope, deleteP1, state.doc)
    expect(nativeChatPendingAttachmentSnapshot(scope).map(({ id }) => id)).toEqual(['p2', 'p3'])
    const undoP1BeforeSettle = state.tr.insert(1, [pill('p1'), schema.text(' ')])
    state = state.apply(undoP1BeforeSettle)
    syncEditorImageReferences(scope, undoP1BeforeSettle, state.doc)
    expect(nativeChatPendingAttachmentSnapshot(scope).map(({ id }) => id)).toEqual([
      'p1',
      'p2',
      'p3'
    ])
    expect(settleNativeChatPendingAttachment(scope, 'p2', '/tmp/p2.png')).toBe(true)
    expect(settleNativeChatPendingAttachment(scope, 'p1', '/tmp/p1.png')).toBe(true)
    expect(readNativeChatComposerDraft(scope).images.map(({ id }) => id)).toEqual(['p1', 'p2'])

    // Deleting p3, letting it settle while stashed, then undoing while p4 is still ahead anchors p3 behind p4.
    const anchorScope = trackScope('scope-pending-anchor')
    addNativeChatPendingAttachment(anchorScope, { id: 'p-first', path: '', pending: true })
    addNativeChatPendingAttachment(anchorScope, { id: 'p-second', path: '', pending: true })
    let anchorState = stateWith(['p-first', 'p-second'])
    const deleteSecond = anchorState.tr.delete(2, anchorState.doc.content.size - 1)
    anchorState = anchorState.apply(deleteSecond)
    syncEditorImageReferences(anchorScope, deleteSecond, anchorState.doc)
    expect(settleNativeChatPendingAttachment(anchorScope, 'p-second', '/tmp/p-second.png')).toBe(
      true
    )
    const undoSecond = anchorState.tr.insert(2, [schema.text(' '), pill('p-second')])
    anchorState = anchorState.apply(undoSecond)
    syncEditorImageReferences(anchorScope, undoSecond, anchorState.doc)
    expect(nativeChatImageRowIds(anchorScope)).toEqual(['p-first', 'p-second'])
    expect(settleNativeChatPendingAttachment(anchorScope, 'p-first', '/tmp/p-first.png')).toBe(true)
    expect(readNativeChatComposerDraft(anchorScope).images.map(({ id }) => id)).toEqual([
      'p-first',
      'p-second'
    ])

    // Stashing p3: settling while stashed stages without draft ownership so clearing releases it.
    const deleteP3 = state.tr.delete(5, state.doc.content.size - 1)
    state = state.apply(deleteP3)
    syncEditorImageReferences(scope, deleteP3, state.doc)
    expect(nativeChatPendingAttachmentSnapshot(scope)).toEqual([])
    expect(pendingClipboardImages.get('p3')).toBe('pending')
    expect(settleNativeChatPendingAttachment(scope, 'p3', '/tmp/p3.png')).toBe(true)
    expect(hasStashedImageAttachment(scope, 'p3')).toBe(true)
    stageSettledImageDraftFile(scope, 'p3', '/tmp/p3.png')
    expect(hasNativeChatStagedFiles(scope)).toBe(true)
    clearStashedImageAttachments(scope)
    expect(hasNativeChatStagedFiles(scope)).toBe(false)

    // Still-pending stashed image cleared before settlement is marked removed and cannot settle.
    addNativeChatPendingAttachment(scope, { id: 'p4', path: '', pending: true })
    pendingClipboardImages.set('p4', 'pending')
    let p4State = stateWith(['p4'])
    const deleteP4 = p4State.tr.delete(1, 2)
    p4State = p4State.apply(deleteP4)
    syncEditorImageReferences(scope, deleteP4, p4State.doc)
    clearStashedImageAttachments(scope)
    expect(pendingClipboardImages.get('p4')).toBe('removed')
    expect(settleNativeChatPendingAttachment(scope, 'p4', '/tmp/p4.png')).toBe(false)
  })
})
