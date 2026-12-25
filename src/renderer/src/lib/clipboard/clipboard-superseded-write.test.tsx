// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SupersededClipboardWriteError } from '#shared/clipboard/clipboard-text'

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))
vi.mock('sonner', () => ({ toast }))

vi.mock('@/store/repos/user-managed-repos', () => ({ useUserManagedRepos: () => [] }))
vi.mock('@/store/use-app-store-keys', () => ({ useAppStoreKey: () => null }))
vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => ({ recordFeatureInteraction: vi.fn() }) }
}))
vi.mock('@/store/actions', () => ({ appStoreActions: { openModal: vi.fn() } }))
vi.mock('@/hooks/skills/discovery/useInstalledAgentSkills', () => ({
  GLOBAL_AGENT_SKILL_SOURCE_KINDS: [],
  useInstalledAgentSkill: () => ({
    installed: false,
    loading: false,
    error: null,
    refresh: vi.fn()
  })
}))
vi.mock('@/hooks/skills/runtime/useActiveProjectSkillRuntime', () => ({
  useActiveProjectSkillRuntime: () => ({
    installDisabledReason: undefined,
    canUseSkillFreshness: false,
    discoveryTarget: undefined
  })
}))
vi.mock('@/components/skills/setup/AgentSkillSetupPanel', () => ({
  AgentSkillSetupPanel: () => null
}))
vi.mock('@/components/agent/icons/AgentIcon', () => ({ AgentIcon: () => null }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: vi.fn(async () => ({ opencode: { activeAccountId: null, accounts: [] } }))
}))
vi.mock('@/components/settings/accounts/account-provider', () => ({
  AccountProvider: ({
    headerAction,
    children
  }: {
    headerAction?: React.ReactNode
    children?: React.ReactNode
  }) => (
    <div>
      {headerAction}
      {children}
    </div>
  ),
  useAccountFilter: () => ({ query: '', match: () => true })
}))
vi.mock('@/components/settings/accounts/add-account-dropdown', () => ({
  AddAccountDropdown: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>
}))
vi.mock('@/components/settings/accounts/provider-account-list', () => ({
  SavedAccountList: () => null
}))
vi.mock('@/components/settings/accounts/account-row-more-menu', () => ({
  AccountRowMoreMenu: () => null
}))
vi.mock('@/components/settings/accounts/account-card', () => ({ AccountCard: () => null }))
vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuContent: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuItem: ({
    children,
    onSelect
  }: {
    children?: React.ReactNode
    onSelect?: (event: React.MouseEvent) => void
  }) => (
    <button type="button" onClick={(event) => onSelect?.(event)}>
      {children}
    </button>
  )
}))
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  DialogContent: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  DialogDescription: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  DialogFooter: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>
}))

import { beginWebClipboardWrite, noteClipboardWrite } from '@/lib/clipboard/clipboard-copy-order'
import { isSupersededClipboardWriteError } from '@/lib/clipboard/clipboard-write-failure'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { getWorktreeCardTaskActions } from '@/components/sidebar/workspace-card/review/worktree-card-task-actions'
import { ManagedDataAccountsSection } from '@/components/settings/accounts/providers/ManagedDataAccountsSection'
import { EphemeralVmsPane } from '@/components/settings/virtual-machines/recipes/EphemeralVmsPane'

const writeClipboardText = vi.fn<(text: string) => Promise<void>>()

beforeEach(() => {
  writeClipboardText.mockReset()
  toast.error.mockReset()
  toast.success.mockReset()
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      ui: { writeClipboardText },
      ephemeralVm: {
        listRecipeCatalog: vi.fn(async () => []),
        listCredentialEnvNames: vi.fn(async () => [])
      },
      plugins: { onChanged: vi.fn(() => () => {}) }
    }
  })
})

afterEach(cleanup)

async function realSupersededError(): Promise<Error> {
  let finishFirst: () => void = () => {}
  const firstValidation = new Promise<void>((resolve) => {
    finishFirst = resolve
  })
  const first = beginWebClipboardWrite(firstValidation)
  const second = beginWebClipboardWrite(Promise.resolve())
  const assertSecond = await second
  assertSecond()
  finishFirst()
  const assertFirst = await first
  let thrown: unknown
  try {
    assertFirst()
  } catch (error) {
    thrown = error
  }
  expect(thrown).toBeInstanceOf(SupersededClipboardWriteError)
  return thrown instanceof Error ? thrown : new Error('expected a thrown error')
}

it('produces a SupersededClipboardWriteError when a newer web copy validates first', async () => {
  const error = await realSupersededError()
  expect(error).toBeInstanceOf(SupersededClipboardWriteError)
  expect(isSupersededClipboardWriteError(error)).toBe(true)
  expect(isSupersededClipboardWriteError(new Error('denied'))).toBe(false)
})

it('keeps the worktree card link copy quiet when a newer copy superseded it', async () => {
  writeClipboardText.mockImplementationOnce(async () => {
    await Promise.resolve()
    noteClipboardWrite()
    throw new SupersededClipboardWriteError('Clipboard write superseded')
  })
  const actions = getWorktreeCardTaskActions(() => {}, {})
  actions.onCopyLink('https://github.com/acme/widgets/issues/1')
  await vi.waitFor(() => expect(writeClipboardText).toHaveBeenCalledTimes(1))
  await Promise.resolve()
  await Promise.resolve()
  expect(toast.error).not.toHaveBeenCalled()
  expect(toast.success).not.toHaveBeenCalled()

  writeClipboardText.mockImplementationOnce(async () => {
    await Promise.resolve()
    noteClipboardWrite()
  })
  actions.onCopyLink('https://github.com/acme/widgets/issues/2')
  await vi.waitFor(() => expect(writeClipboardText).toHaveBeenCalledTimes(2))
  await Promise.resolve()
  await Promise.resolve()
  expect(toast.success).not.toHaveBeenCalled()

  writeClipboardText.mockRejectedValueOnce(new Error('denied'))
  actions.onCopyLink('https://github.com/acme/widgets/issues/3')
  await vi.waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
  expect(toast.error).toHaveBeenCalledWith(
    'Failed to copy link',
    expect.objectContaining({ description: undefined })
  )

  writeClipboardText.mockResolvedValueOnce(undefined)
  actions.onCopyLink('https://github.com/acme/widgets/issues/4')
  await vi.waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
  expect(toast.success).toHaveBeenCalledWith('Issue link copied')
})

it('keeps the EphemeralVmsPane prompt copy quiet when a newer copy superseded it', async () => {
  render(<EphemeralVmsPane />)
  const copyButton = await screen.findByRole('button', { name: 'Copy' })

  writeClipboardText.mockRejectedValueOnce(await realSupersededError())
  fireEvent.click(copyButton)
  await vi.waitFor(() => expect(writeClipboardText).toHaveBeenCalledTimes(1))
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
  expect(toast.error).not.toHaveBeenCalled()

  writeClipboardText.mockRejectedValueOnce(new Error('denied'))
  fireEvent.click(copyButton)
  await vi.waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
})

it('keeps the ManagedDataAccountsSection setup copy quiet when a newer copy superseded it', async () => {
  render(<ManagedDataAccountsSection provider="opencode" target={{ kind: 'local' }} />)
  const copyButton = await screen.findByRole('button', { name: 'Copy setup command' })

  writeClipboardText.mockRejectedValueOnce(await realSupersededError())
  fireEvent.click(copyButton)
  await vi.waitFor(() => expect(writeClipboardText).toHaveBeenCalledTimes(1))
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
  expect(screen.queryAllByRole('alert')).toHaveLength(0)

  writeClipboardText.mockRejectedValueOnce(new Error('denied'))
  fireEvent.click(copyButton)
  await vi.waitFor(() => {
    const alerts = screen.getAllByRole('alert')
    expect(alerts.length).toBeGreaterThan(0)
    expect(alerts.every((alert) => alert.textContent?.includes('denied'))).toBe(true)
  })
})

it('stays idle instead of failed in the clipboard feedback hook when superseded', async () => {
  const onCopyError = vi.fn()
  const page = renderHook(() =>
    useClipboardTextCopyFeedback('text', {
      writeText: async () => {
        throw new SupersededClipboardWriteError('Clipboard write superseded')
      },
      onCopyError
    })
  )
  let copied = true
  await act(async () => {
    copied = await page.result.current.copyText()
  })
  expect(copied).toBe(false)
  expect(page.result.current.status).toBe('idle')
  expect(onCopyError).not.toHaveBeenCalled()

  page.rerender()
  const failing = renderHook(() =>
    useClipboardTextCopyFeedback('text', {
      writeText: async () => {
        throw new Error('denied')
      },
      onCopyError
    })
  )
  await act(async () => {
    copied = await failing.result.current.copyText()
  })
  expect(copied).toBe(false)
  expect(failing.result.current.status).toBe('failed')
  expect(onCopyError).toHaveBeenCalledTimes(1)
})
