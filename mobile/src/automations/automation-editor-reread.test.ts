// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AutomationDraft } from './automation-draft'
import { bootSession, makeDraft } from './use-automation-create-attempt.test-fixture'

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
})
