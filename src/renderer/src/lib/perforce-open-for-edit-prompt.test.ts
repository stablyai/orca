import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MODAL_DISMISSED_KEY } from '@/store/slices/ui/modal-slot-dismissal'
import { useAppStore } from '@/store'
import {
  alwaysOpenForEdit,
  answerOpenForEditPrompt,
  askToOpenForEdit
} from './perforce-open-for-edit-prompt'

const modal = vi.hoisted(
  (): { active: string; data: Record<string, unknown> | null; opened: number } => ({
    active: 'none',
    data: null,
    opened: 0
  })
)
const updateSettingsOrThrow = vi.hoisted(() => vi.fn(async (_updates: unknown) => {}))

vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({
      settings: { perforce: { saveReadOnlyBehavior: 'ask', refreshIntervalSeconds: 30 } },
      activeModal: modal.active,
      updateSettingsOrThrow,
      // Like the store: the singleton slot settles whatever modal it replaces.
      openModal: (name: string, data: Record<string, unknown>) => {
        const dismissed = modal.data?.[MODAL_DISMISSED_KEY]
        modal.active = name
        modal.data = data
        modal.opened += 1
        if (typeof dismissed === 'function') {
          dismissed()
        }
      }
    })
  }
}))

// Like the dialog: the "Always open for edit" button closes the modal right away.
function closeDialog(): void {
  const dismissed = modal.data?.[MODAL_DISMISSED_KEY]
  modal.active = 'none'
  modal.data = null
  if (typeof dismissed === 'function') {
    dismissed()
  }
}

// Like the dialog's buttons: answer, then close the modal.
function decide(open: boolean): void {
  answerOpenForEditPrompt(open)
  closeDialog()
}

beforeEach(() => {
  answerOpenForEditPrompt(false)
  modal.active = 'none'
  modal.data = null
  modal.opened = 0
})

describe('askToOpenForEdit', () => {
  it("answers with the dialog's choice, and a second save of the file shares it", async () => {
    const first = askToOpenForEdit('a.cs', 'ws')
    const second = askToOpenForEdit('a.cs', 'ws')
    expect(modal.opened).toBe(1)
    answerOpenForEditPrompt(true)
    await expect(first).resolves.toBe(true)
    await expect(second).resolves.toBe(true)
  })

  it('asks about another file once the first is answered, and answers each with its own choice', async () => {
    const first = askToOpenForEdit('a.cs', 'ws')
    const other = askToOpenForEdit('a.cs', 'other')
    expect(modal.opened).toBe(1)
    decide(true)
    await expect(first).resolves.toBe(true)
    expect(modal.opened).toBe(2)
    decide(false)
    await expect(other).resolves.toBe(false)
  })

  it('"Always open for edit" opens this file and stops asking, keeping the other settings', async () => {
    const save = askToOpenForEdit('a.cs', 'ws')
    const always = alwaysOpenForEdit()
    closeDialog()
    await always
    await expect(save).resolves.toBe(true)
    expect(updateSettingsOrThrow).toHaveBeenCalledWith({
      perforce: expect.objectContaining({
        saveReadOnlyBehavior: 'auto',
        refreshIntervalSeconds: 30
      })
    })
  })

  it('does not open the file when "Always open for edit" cannot be saved', async () => {
    updateSettingsOrThrow.mockRejectedValueOnce(new Error('disk full'))
    const save = askToOpenForEdit('a.cs', 'ws')
    const always = alwaysOpenForEdit()
    closeDialog()
    await expect(always).rejects.toThrow('disk full')
    await expect(save).resolves.toBe(false)
  })

  it('declines a prompt that another modal replaced, and its queue without evicting that modal', async () => {
    const first = askToOpenForEdit('a.cs', 'ws')
    const second = askToOpenForEdit('b.cs', 'ws')
    useAppStore.getState().openModal('add-repo', {})
    await expect(first).resolves.toBe(false)
    await expect(second).resolves.toBe(false)
    expect(modal.active).toBe('add-repo')
  })
})
