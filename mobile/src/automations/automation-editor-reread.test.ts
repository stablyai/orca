// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { automationDraftPatch, type AutomationDraft } from './automation-draft'
import {
  botAutomationChanged,
  botAutomationDraft,
  botAutomationUpdates,
  rebasedBotAutomationDraft
} from './bot-automation-edit-draft'
import { bootSession, makeDraft, makeRow } from './use-automation-create-attempt.test-fixture'

afterEach(() => {
  vi.resetModules()
})

/** Mounts an automation's edit form as it opens on `listed`. */
async function mountEditForm(editKey: string, listed: AutomationDraft) {
  const { useAutomationEditorDraft } = await import('./use-automation-editor-draft')
  let form!: ReturnType<typeof useAutomationEditorDraft>
  function Harness() {
    form = useAutomationEditorDraft(editKey, () => listed, undefined)
    return null
  }
  let renderer!: ReturnType<typeof create>
  await act(async () => void (renderer = create(createElement(Harness))))
  return { form: () => form, unmount: () => act(async () => renderer.unmount()) }
}

describe('an open automation form when the computer saves', () => {
  it('a later rebase keeps edits and a picked target, and drops fields put back to the saved value', async () => {
    const session = await bootSession(new Map<string, string | null>())
    const editKey = session.automationEditorDraftKey('later-rebase-host', undefined, 'auto-1')
    const saved = makeDraft({ prompt: 'Saved', rrule: '0 9 * * *' })
    const { form, unmount } = await mountEditForm(editKey, saved)
    try {
      await act(async () => form().rebase(saved))
      await act(async () => {
        form().choose(['rrule', 'prompt', 'setupId', 'workspaceMode', 'workspaceId'])
        form().setDraft((now) => ({
          ...now,
          prompt: 'Typed',
          workspaceId: 'picked',
          targetEdited: true
        }))
      })
      await act(async () =>
        form().rebase({
          ...saved,
          rrule: '0 18 * * *',
          workspaceMode: 'existing',
          workspaceId: 'w2'
        })
      )
      expect(form().draft).toMatchObject({
        prompt: 'Typed',
        rrule: '0 18 * * *',
        workspaceMode: 'new_per_run',
        workspaceId: 'picked'
      })
    } finally {
      await unmount()
    }
  })

  it('a restored text edit does not put back the target the desktop has changed since', async () => {
    const session = await bootSession(new Map<string, string | null>())
    const editKey = session.automationEditorDraftKey('restored-text-host', undefined, 'auto-1')
    session.saveAutomationEditorDraft(editKey, { prompt: 'Typed', targetEdited: true })
    const listed = makeDraft({ prompt: 'Saved', workspaceMode: 'existing', workspaceId: 'w1' })
    const { form, unmount } = await mountEditForm(editKey, listed)
    try {
      await act(async () => form().rebase({ ...listed, workspaceId: 'w2' }))
      expect(form().draft).toMatchObject({ prompt: 'Typed', workspaceId: 'w2' })
    } finally {
      await unmount()
    }
  })

  it('adopts a remote rename when the name only differs by surrounding spaces, while keeping mid-word typing and real renames', async () => {
    const session = await bootSession(new Map<string, string | null>())
    const editKey = session.automationEditorDraftKey('trimmed-name-host', undefined, 'auto-1')
    const saved = makeDraft({ name: 'Daily', prompt: 'Saved', rrule: '0 9 * * *' })
    const { form, unmount } = await mountEditForm(editKey, saved)
    try {
      await act(async () => form().rebase(saved))
      await act(async () => {
        form().choose(['name', 'prompt'])
        form().setDraft((now) => ({ ...now, name: 'Daily ', prompt: 'Updated prompt' }))
      })
      // Whitespace-only name diffs are not persisted to the draft row, so a reopen cannot undo a remote rename.
      expect(session.readAutomationEditorDraft(editKey)).toEqual({ prompt: 'Updated prompt' })

      // A poll or unrelated update that leaves the saved name alone keeps the trailing space while typing.
      await act(async () => form().rebase({ ...saved, rrule: '0 10 * * *' }))
      expect(form().draft).toMatchObject({ name: 'Daily ', rrule: '0 10 * * *' })

      // Once the saved name actually changes elsewhere, adopt it instead of overwriting on Save.
      await act(async () => form().rebase({ ...saved, name: 'Morning', rrule: '0 10 * * *' }))
      expect(form().draft).toMatchObject({ name: 'Morning', prompt: 'Updated prompt' })
      expect(form().savedTextChanged('name')).toBe(false)
      expect(automationDraftPatch(form().draft, form().original.current)).toEqual({
        prompt: 'Updated prompt'
      })

      await act(async () => {
        form().choose(['name'])
        form().setDraft((now) => ({ ...now, name: 'Weekly ' }))
      })
      await act(async () => form().rebase({ ...saved, name: 'Evening', rrule: '0 10 * * *' }))
      expect(form().draft.name).toBe('Weekly ')
      expect(form().savedTextChanged('name')).toBe(true)
      expect(automationDraftPatch(form().draft, form().original.current)).toEqual({
        name: 'Weekly',
        prompt: 'Updated prompt'
      })
    } finally {
      await unmount()
    }
  })

  it('a bot automation rebase adopts a remote rename over whitespace-only name edits while keeping mid-word typing and real edits', () => {
    const from = makeRow('ck-1', { name: 'Daily', prompt: 'Saved' }).automation
    const unchangedName = makeRow('ck-1', {
      name: 'Daily',
      prompt: 'Remote prompt',
      updatedAt: 2
    }).automation
    const renamedRemotely = makeRow('ck-1', {
      name: 'Morning',
      prompt: 'Saved',
      updatedAt: 3
    }).automation

    const midTyping = rebasedBotAutomationDraft(
      { ...botAutomationDraft(from), name: 'Daily ' },
      from,
      unchangedName
    )
    expect(midTyping).toMatchObject({ name: 'Daily ', prompt: 'Remote prompt' })
    expect(botAutomationChanged(unchangedName, midTyping)).toBe(false)

    const adopted = rebasedBotAutomationDraft(
      { ...botAutomationDraft(from), name: 'Daily ', prompt: 'Updated prompt' },
      from,
      renamedRemotely
    )
    expect(adopted).toMatchObject({ name: 'Morning', prompt: 'Updated prompt' })
    expect(botAutomationUpdates(renamedRemotely, adopted, 0)).toEqual({ prompt: 'Updated prompt' })

    const cleared = rebasedBotAutomationDraft(
      { ...botAutomationDraft(from), name: '   ' },
      from,
      renamedRemotely
    )
    expect(cleared.name).toBe('   ')
  })
})
