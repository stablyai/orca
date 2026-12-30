// @vitest-environment happy-dom
import { act, render } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { getDiskBaselineSignature } from '#shared/file-write/disk-baseline-signature'
import type { FileWriteDiskPrecondition } from '#shared/file-write/file-write-disk-precondition'
import { ConfirmationDialogContext } from '@/lib/confirmation/confirmation-dialog-context'
import {
  BotSettingsLeaveGuardContext,
  createBotSettingsLeaveGuards
} from '@/components/bots/settings-view/bot-settings-leave-guard'
import { useAppStore } from '@/store'
import { useSoulDraft } from './use-soul-draft'
import { type BotHomeFile, useBotHomeFile } from './use-bot-home-file'
import type { BotHome } from './bot-home-files'

const host = vi.hoisted(() => {
  const written: string[] = []
  const slow: { save: Promise<void> | null } = { save: null }
  return { disk: '', unreachable: false, loseReply: false, written, slow }
})
vi.mock('@/runtime/files/reads/runtime-file-read-client', () => ({
  readRuntimeFileContent: async () => ({ content: host.disk })
}))
vi.mock('@/runtime/files/mutations/runtime-file-mutation-client', () => ({
  writeRuntimeFile: async (
    _context: unknown,
    _path: string,
    next: string,
    _encoding: undefined,
    { expectedSignature }: Extract<FileWriteDiskPrecondition, { expectedSignature: unknown }>
  ) => {
    await host.slow.save
    if (host.unreachable) {
      throw new Error('unreachable')
    }
    const ok =
      JSON.stringify(getDiskBaselineSignature(host.disk)) === JSON.stringify(expectedSignature)
    if (ok) {
      host.disk = next
      host.written.push(next)
    }
    if (host.loseReply) {
      host.unreachable = true
      throw new Error('no reply')
    }
    return { ok }
  }
}))
vi.mock('@/app-shell/shutdown/use-save-before-window-close', () => ({
  useSaveBeforeWindowClose: () => {}
}))

let homes = 0
let home: BotHome
beforeEach(() => {
  host.disk = 'start'
  host.written.length = 0
  host.unreachable = false
  host.loseReply = false
  host.slow.save = null
  home = { bot: { hostId: 'local', folderWorkspaceId: 'f' }, folderPath: `/bot-${homes++}` }
})

async function openSoul(choice?: 'mine' | 'theirs') {
  const guards = createBotSettingsLeaveGuards()
  const soul: { current: ReturnType<typeof useSoulDraft> } = { current: undefined! }
  let refreshFile = async (): Promise<void> => {}
  const opened = home
  function Editor({ file }: { file: BotHomeFile & { disk: string } }): null {
    soul.current = useSoulDraft(file, opened)
    return null
  }
  function Page(): ReactNode {
    const file = useBotHomeFile(opened, 'SOUL.md')
    refreshFile = file.refresh
    return file.disk === null ? null : createElement(Editor, { file: { ...file, disk: file.disk } })
  }
  const page = render(
    createElement(
      ConfirmationDialogContext,
      {
        value: async ({ onCancelClicked }) => {
          if (choice === 'theirs') {
            onCancelClicked?.()
          }
          return choice === 'mine'
        }
      },
      createElement(BotSettingsLeaveGuardContext, { value: guards }, createElement(Page))
    )
  )
  await act(async () => {})
  return {
    soul,
    refresh: () => act(() => refreshFile()),
    goBack: async () => {
      // The page closes before a render can show the answer.
      await act(async () => {
        if (await guards.ask()) {
          page.unmount()
        }
      })
    },
    leave: async () => {
      page.unmount()
      await act(async () => {})
    }
  }
}

it('keeps the text when the file had changed unnoticed', async () => {
  const page = await openSoul()
  act(() => page.soul.current.setDraft('mine'))
  host.disk = 'theirs'
  // A click on Back blurs the field first.
  act(() => page.soul.current.saveDraft())
  await page.leave()

  const { soul } = await openSoul()
  expect(soul.current).toMatchObject({ draft: 'mine', changedOnDisk: true })
  expect(host.disk).toBe('theirs')
})

it('keeps the text when the page goes away during a conflict', async () => {
  const page = await openSoul()
  act(() => page.soul.current.setDraft('mine'))
  host.disk = 'theirs'
  await page.refresh()
  expect(page.soul.current.changedOnDisk).toBe(true)
  await page.leave()

  const { soul } = await openSoul()
  expect(soul.current).toMatchObject({ draft: 'mine', changedOnDisk: true })
})

it('keeps the text when the last save fails', async () => {
  const page = await openSoul()
  act(() => page.soul.current.setDraft('mine'))
  host.unreachable = true
  await page.leave()

  host.unreachable = false
  const again = await openSoul()
  expect(again.soul.current).toMatchObject({ draft: 'mine', state: 'unsaved' })
  await again.leave()
  expect(host.disk).toBe('mine')

  host.disk = 'theirs'
  expect((await openSoul()).soul.current.draft).toBe('theirs')
})

it.each(['mine', 'theirs'] as const)('does not ask again after the answer "%s"', async (choice) => {
  const page = await openSoul(choice)
  act(() => page.soul.current.setDraft('mine'))
  host.disk = 'theirs'
  await page.refresh()
  await page.goBack()
  expect(host.disk).toBe(choice)

  host.disk = 'later'
  const { soul } = await openSoul()
  expect(soul.current).toMatchObject({ draft: 'later', changedOnDisk: false })
})

function signIn(userId: string | null): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the account's id is read.
  const status = { cloud: userId ? { userId } : null } as ReturnType<
    typeof useAppStore.getState
  >['orcaProfileAuthStatus']
  act(() => useAppStore.setState({ orcaProfileAuthStatus: status }))
}

it('shows kept text only for its bot, on its host, under its account', async () => {
  signIn('owner')
  const page = await openSoul()
  act(() => page.soul.current.setDraft('mine'))
  host.disk = 'theirs'
  // Signing out before the page closes must not hand the text to the next account.
  signIn(null)
  await page.leave()

  const own = home
  const shown = async (): Promise<string> => {
    const { soul, leave } = await openSoul()
    const { draft } = soul.current
    await leave()
    return draft
  }
  home = { ...own, bot: { ...own.bot, folderWorkspaceId: 'another bot' } }
  expect(await shown()).toBe('theirs')
  home = { ...own, bot: { ...own.bot, hostId: 'runtime:other' } }
  expect(await shown()).toBe('theirs')
  home = own
  signIn(null)
  expect(await shown()).toBe('theirs')
  signIn('someone else')
  const other = await openSoul()
  expect(other.soul.current.draft).toBe('theirs')
  act(() => other.soul.current.setDraft('not mine'))
  await other.leave()
  signIn('owner')
  expect(await shown()).toBe('mine')
})

it('keeps text typed after a sign-in from the next account', async () => {
  signIn(null)
  const page = await openSoul()
  signIn('owner')
  act(() => page.soul.current.setDraft('mine'))
  host.unreachable = true
  await page.leave()

  signIn('someone else')
  const other = await openSoul()
  expect(other.soul.current.draft).toBe('start')
  await other.leave()
  signIn('owner')
  expect((await openSoul()).soul.current.draft).toBe('mine')
})

it('changes to the text of the account that signs in while the page is open', async () => {
  signIn('owner')
  const page = await openSoul()
  act(() => page.soul.current.setDraft('mine'))
  host.disk = 'theirs'
  await page.refresh()

  signIn('someone else')
  expect(page.soul.current).toMatchObject({ draft: 'theirs', changedOnDisk: false })
  act(() => page.soul.current.setDraft('not mine'))
  signIn('owner')
  expect(page.soul.current).toMatchObject({ draft: 'mine', changedOnDisk: true })
  await vi.waitFor(() => expect(host.disk).toBe('not mine'))
})

it('gives text typed while signed out to the account that signs in', async () => {
  signIn(null)
  const page = await openSoul()
  host.unreachable = true
  act(() => page.soul.current.setDraft('mine'))
  signIn('owner')
  expect(page.soul.current.draft).toBe('mine')
  act(() => page.soul.current.setDraft('mine, longer'))
  signIn('someone else')
  expect(page.soul.current.draft).toBe('start')
  signIn('owner')
  expect(page.soul.current.draft).toBe('mine, longer')
})

it('does not call an undo saved while a failed save may have landed', async () => {
  const page = await openSoul()
  host.loseReply = true
  act(() => page.soul.current.setDraft('one'))
  await act(async () => page.soul.current.saveDraft())
  act(() => page.soul.current.setDraft('start'))
  expect(page.soul.current.state).toBe('unsaved')

  host.unreachable = false
  host.loseReply = false
  await page.refresh()
  expect(page.soul.current).toMatchObject({ draft: 'start', state: 'unsaved' })
  await page.leave()
  expect(host.disk).toBe('start')
})

it('sees no conflict in its own text after two saves failed', async () => {
  const page = await openSoul()
  host.unreachable = true
  act(() => page.soul.current.setDraft('one'))
  act(() => page.soul.current.saveDraft())
  act(() => page.soul.current.setDraft('two'))
  act(() => page.soul.current.saveDraft())
  await page.leave()

  host.unreachable = false
  const { soul } = await openSoul()
  expect(soul.current).toMatchObject({ draft: 'two', changedOnDisk: false, state: 'unsaved' })
})

it('keeps an undo that failed after a save whose reply was lost', async () => {
  const page = await openSoul()
  host.loseReply = true
  act(() => page.soul.current.setDraft('one'))
  act(() => page.soul.current.saveDraft())
  act(() => page.soul.current.setDraft('start'))
  await page.leave()
  expect(host.disk).toBe('one')

  host.unreachable = false
  host.loseReply = false
  const again = await openSoul()
  expect(again.soul.current).toMatchObject({ draft: 'start', state: 'unsaved' })
  await again.leave()
  expect(host.disk).toBe('start')
})

it('hands a running save to the page that opens meanwhile', async () => {
  const page = await openSoul()
  let land = (): void => {}
  host.slow.save = new Promise((resolve) => {
    land = resolve
  })
  act(() => page.soul.current.setDraft('one'))
  act(() => page.soul.current.saveDraft())
  act(() => page.soul.current.setDraft('two'))
  await page.leave()

  const again = await openSoul()
  expect(again.soul.current).toMatchObject({ draft: 'two', state: 'saving' })
  act(() => again.soul.current.setDraft('start'))
  await again.leave()
  land()
  await vi.waitFor(() => expect(host.written).toEqual(['one', 'two', 'start']))
  expect((await openSoul()).soul.current).toMatchObject({ draft: 'start', changedOnDisk: false })
})

it.each(['keepMine', 'takeTheirs'] as const)('forgets kept text after %s', async (choice) => {
  const page = await openSoul()
  act(() => page.soul.current.setDraft('mine'))
  host.disk = 'theirs'
  await page.leave()

  const again = await openSoul()
  await act(async () => again.soul.current[choice]())
  await again.refresh()
  await again.leave()
  host.disk = 'later'
  expect((await openSoul()).soul.current).toMatchObject({ draft: 'later', changedOnDisk: false })
})
