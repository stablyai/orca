// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { SharedBotHostsState } from '../../../../../shared/bots/shared-with-me/shared-bot-hosts'
import { installSharedBotHostCatalog } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { BotRow } from '../sidebar/rows/BotRow'
import { useBotShareLine } from './BotShareMark'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the share line reads only these fields.
const OWNED = {
  id: 'bot-1',
  hostId: 'local',
  shares: [
    { kind: 'account', shareId: 's1', accountId: 'a1', name: 'Mara', email: 'm@x.dev', addedAt: 1 }
  ]
} as unknown as Bot

let changed: (state: SharedBotHostsState) => void = () => {}
let uninstall = (): void => {}

function ShareLine(): React.JSX.Element {
  return <p>{useBotShareLine(OWNED) ?? 'none'}</p>
}

/** The real catalog, as main says whether this account's Orca Cloud takes shares. */
async function cloudTakesShares(sharing: boolean | null): Promise<void> {
  Reflect.set(window, 'api', {
    sharedBotHosts: {
      list: async () => ({ hosts: [], sharing }),
      onChanged: (listener: typeof changed) => {
        changed = listener
        return () => {}
      }
    }
  })
  await act(async () => {
    uninstall = installSharedBotHostCatalog()
  })
}

afterEach(() => {
  cleanup()
  useAppStore.setState({ notificationsMutedByWorktree: {} })
  uninstall()
  Reflect.deleteProperty(window, 'api')
})

describe('the owner’s share line', () => {
  it('names the people only while the cloud takes shares', async () => {
    await cloudTakesShares(true)
    render(<ShareLine />)
    expect(screen.getByText('Shared with Mara')).toBeTruthy()
    act(() => changed({ hosts: [], sharing: false }))
    expect(screen.getByText('none')).toBeTruthy()
    act(() => changed({ hosts: [], sharing: null }))
    expect(screen.getByText('none')).toBeTruthy()
    act(() => changed({ hosts: [], sharing: true }))
    expect(screen.getByText('Shared with Mara')).toBeTruthy()
  })
})

it('sits whole right after the name, which shortens, then the muted bell', async () => {
  await cloudTakesShares(true)
  const name = 'Neighbourhood newsletter and events editor'
  useAppStore.setState({ notificationsMutedByWorktree: { [folderWorkspaceKey('fw-1')]: true } })
  render(
    <ConfirmationDialogProvider>
      <TooltipProvider>
        <BotRow
          bot={makeTestBot({ name, folderWorkspaceId: 'fw-1', shares: OWNED.shares })}
          home={makeFolderWorkspace({ id: 'fw-1', folderPath: '/bots/news' })}
          isActive={false}
          onOpen={() => {}}
        />
      </TooltipProvider>
    </ConfirmationDialogProvider>
  )
  const title = screen.getByText(name)
  const mark = screen.getByRole('img', { name: 'Shared with Mara' })
  expect(title.nextElementSibling).toBe(mark)
  expect(mark.nextElementSibling).toBe(screen.getByRole('img', { name: 'Notifications muted' }))
  expect([...title.classList]).toEqual(expect.arrayContaining(['min-w-0', 'truncate']))
  expect(mark.classList.contains('shrink-0')).toBe(true)
})
