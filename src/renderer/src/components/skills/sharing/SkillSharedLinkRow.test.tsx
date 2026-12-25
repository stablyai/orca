// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { installAppKeyboardRouter } from '@/lib/keyboard/app-keyboard-router'
import type {
  SkillCloudOperation,
  SkillCloudOwnedShare
} from '../../../../../shared/skills/sharing/skill-cloud-contract'
import { useSkillsPageKeyboardNavigation } from '../catalog/use-skills-page-keyboard-navigation'
import { SkillSharedLinkRow } from './SkillSharedLinkRow'

const link: SkillCloudOwnedShare = {
  id: 'share-1',
  url: 'https://share.example/s/1',
  packageId: 'package-1',
  name: 'release-notes',
  description: '',
  createdAt: '2026-11-03T00:00:00Z'
}
const deletePackage = vi.fn<(packageId: string) => Promise<SkillCloudOperation<void>>>()
const onRevoke = vi.fn()
const onDeleted = vi.fn()
const leavePage = vi.fn()
const noop = (): void => {}

/** The Skills page's own Escape handling around one row, or none once the link is gone. */
function Page({ share }: { share: SkillCloudOwnedShare | null }): React.JSX.Element {
  useSkillsPageKeyboardNavigation({
    closeSkillsPage: noop,
    exitSelection: noop,
    exitSharedLinks: leavePage,
    selectionMode: null,
    view: 'shared'
  })
  return (
    <ConfirmationDialogProvider>
      <TooltipProvider>
        <ul>
          {share ? (
            <SkillSharedLinkRow
              share={share}
              busy={false}
              onRevoke={onRevoke}
              onDeleted={onDeleted}
            />
          ) : null}
        </ul>
      </TooltipProvider>
    </ConfirmationDialogProvider>
  )
}

const unshare = (): HTMLElement => screen.getByRole('button', { name: 'Unshare' })
const deleteItem = (): Promise<HTMLElement> => {
  fireEvent.pointerDown(screen.getByRole('button', { name: /^More actions/ }), { button: 0 })
  return screen.findByRole('menuitem', { name: 'Delete from the Cloud' })
}
const closed = (): Promise<void> => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
/** Presses a button of the dialog; a second queued question would keep it open. */
const answer = async (name: string): Promise<void> => {
  fireEvent.click(await screen.findByRole('button', { name }))
  await closed()
}
const confirmDelete = async (): Promise<void> => {
  const item = await deleteItem()
  // The row unlocks a render after the last request settles.
  await waitFor(() => expect(item.getAttribute('aria-disabled')).toBeNull())
  fireEvent.click(item)
  await answer('Delete with all links')
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(toast, 'error').mockReturnValue('error')
  vi.spyOn(toast, 'success').mockReturnValue('success')
  vi.stubGlobal('api', { ...window.api, skills: { deletePackage } })
  installAppKeyboardRouter()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('shared link row', () => {
  it.each<[string, () => Promise<SkillCloudOperation<void>>]>([
    ['rejects', () => Promise.reject(new Error('offline'))],
    [
      'throws',
      () => {
        throw new Error('no bridge')
      }
    ],
    ['needs a new sign-in', async () => ({ status: 'reconnect-required' })]
  ])('reports a delete that %s once, then runs a newly confirmed one', async (_how, fail) => {
    deletePackage
      .mockImplementationOnce(fail)
      .mockResolvedValueOnce({ status: 'ok', value: undefined })
    render(<Page share={link} />)

    await confirmDelete()
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(onDeleted).not.toHaveBeenCalled()

    await confirmDelete()
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1))
    expect(deletePackage.mock.calls).toEqual([['package-1'], ['package-1']])
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.success).toHaveBeenCalledTimes(1)
  })

  it('sends nothing on Cancel or Escape, and Escape leaves only the dialog', async () => {
    render(<Page share={link} />)
    fireEvent.click(unshare())
    await answer('Cancel')

    fireEvent.click(await deleteItem())
    fireEvent.keyDown(await screen.findByRole('dialog'), { key: 'Escape' })
    await closed()
    expect(leavePage).not.toHaveBeenCalled()
    expect(onRevoke).not.toHaveBeenCalled()
    expect(deletePackage).not.toHaveBeenCalled()

    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(leavePage).toHaveBeenCalledTimes(1)
  })

  it('asks one question for repeated presses and an already open menu', async () => {
    render(<Page share={link} />)
    const button = unshare()
    const item = await deleteItem()
    fireEvent.click(button)
    fireEvent.click(button)
    fireEvent.click(item)

    await answer('Confirm unshare')
    expect(onRevoke).toHaveBeenCalledTimes(1)
    expect(deletePackage).not.toHaveBeenCalled()
  })

  it.each([
    ['the link goes away', null],
    ['the link points at another package', { ...link, packageId: 'package-2' }]
  ])('drops the question when %s', async (_why, next) => {
    const { rerender } = render(<Page share={link} />)
    fireEvent.click(await deleteItem())
    await screen.findByRole('dialog')
    rerender(<Page share={next} />)
    await closed()
    expect(deletePackage).not.toHaveBeenCalled()
  })

  it('blocks both actions while a delete runs, then asks again before a second one', async () => {
    const running = Promise.withResolvers<SkillCloudOperation<void>>()
    deletePackage.mockReturnValueOnce(running.promise)
    render(<Page share={link} />)
    await confirmDelete()
    const button = unshare()
    await waitFor(() => expect(button.getAttribute('aria-disabled')).toBe('true'))
    fireEvent.click(button)
    expect(screen.queryByRole('dialog')).toBeNull()
    const item = await deleteItem()
    await waitFor(() => expect(item.getAttribute('aria-disabled')).toBe('true'))
    fireEvent.click(item)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(item.getAttribute('aria-disabled')).toBe('true')
    fireEvent.keyDown(item, { key: 'Escape' })
    running.resolve({ status: 'ok', value: undefined })
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('dialog')).toBeNull()

    // The list has not refreshed yet, so the link is still here.
    await waitFor(() => expect(button.getAttribute('aria-disabled')).toBe('false'))
    fireEvent.click(button)
    await answer('Confirm unshare')
    expect(onRevoke).toHaveBeenCalledTimes(1)
    expect(deletePackage).toHaveBeenCalledTimes(1)
  })

  it('finishes a sent delete after its row is gone, without repeating it', async () => {
    const running = Promise.withResolvers<SkillCloudOperation<void>>()
    deletePackage.mockReturnValueOnce(running.promise)
    const { rerender } = render(<Page share={link} />)
    await confirmDelete()
    rerender(<Page share={null} />)
    running.resolve({ status: 'ok', value: undefined })
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1))
    expect(deletePackage).toHaveBeenCalledTimes(1)
  })
})
