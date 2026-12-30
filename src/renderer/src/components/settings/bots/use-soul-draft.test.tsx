// @vitest-environment happy-dom
import { act, render } from '@testing-library/react'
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

const host = vi.hoisted(() => ({ disk: '', unreachable: false }))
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
    if (host.unreachable) {
      throw new Error('unreachable')
    }
    const ok =
      JSON.stringify(getDiskBaselineSignature(host.disk)) === JSON.stringify(expectedSignature)
    if (ok) {
      host.disk = next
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
  host.unreachable = false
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
  function Page(): React.JSX.Element | null {
    const file = useBotHomeFile(opened, 'SOUL.md')
    refreshFile = file.refresh
    return file.disk === null ? null : <Editor file={{ ...file, disk: file.disk }} />
  }
  const page = render(
    <ConfirmationDialogContext
      value={async ({ onCancelClicked }) => {
        if (choice === 'theirs') {
          onCancelClicked?.()
        }
        return choice === 'mine'
      }}
    >
      <BotSettingsLeaveGuardContext value={guards}>
        <Page />
      </BotSettingsLeaveGuardContext>
    </ConfirmationDialogContext>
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
