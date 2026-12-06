// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as BotCatalog from '@/lib/bot-catalog'
import type * as HandToBotWorkspace from './hand-to-bot-workspace'
import type { Bot } from '../../../../../shared/bot-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import { HandToBotFlow } from './HandToBotFlow'

type NewBotDialogProps = {
  onOpenChange: (open: boolean, made?: Bot) => void
  onCreated?: (bot: Bot) => void
}

const mocks = vi.hoisted(() => {
  const state: { newBotDialog: NewBotDialogProps | null; bots: Bot[]; owner: Bot | null } = {
    newBotDialog: null,
    bots: [],
    owner: null
  }
  return state
})

vi.mock('../NewBotDialog', () => ({
  NewBotDialog: (props: NewBotDialogProps) => {
    mocks.newBotDialog = props
    return <div data-new-bot-dialog="true" />
  }
}))
vi.mock('@/lib/bot-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof BotCatalog>()),
  useBots: () => mocks.bots,
  takeOverWorkspace: vi.fn()
}))
vi.mock('../use-worktree-bot', () => {
  const ancestors: readonly [] = []
  return { selectFolderAncestors: () => ancestors, botOfFolders: () => mocks.owner }
})
vi.mock('@/lib/keyboard/shortcut-platform', () => ({ getShortcutPlatform: () => 'darwin' }))
// No home to move under: the hand-over fails before touching the workspace.
vi.mock('./hand-to-bot-workspace', async (importOriginal) => ({
  ...(await importOriginal<typeof HandToBotWorkspace>()),
  botHomeParentFor: () => null
}))
vi.mock('@/components/sidebar/workspace-card/activity/useWorktreeAgentRows', () => ({
  useWorktreeAgentRows: () => []
}))
vi.mock('../use-bot-purposes', () => ({ useBotPurposes: () => new Map<string, string>() }))
vi.mock('../BotAvatar', () => ({ BotAvatar: () => <span /> }))

const worktree: Worktree = {
  id: 'repo-1::/tmp/feature',
  repoId: 'repo-1',
  path: '/tmp/feature',
  head: 'abc123',
  branch: 'refs/heads/feature',
  isBare: false,
  isMainWorktree: false,
  displayName: 'feature',
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0
}
const madeBot: Bot = {
  id: 'bot-1',
  name: 'Feature bot',
  hostId: 'local',
  folder: 'feature-bot',
  folderWorkspaceId: 'fw-1',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  chatSessionId: null,
  linear: null,
  github: null,
  createdAt: 1,
  updatedAt: 1
}

const pickerBots = ['Aster', 'Bracken', 'Cedar', 'Dune', 'Ember', 'Fern', 'Grove'].map(
  (name, index) => ({ ...madeBot, name, id: name.toLowerCase(), sidebarOrder: index })
)

let root: Root
let container: HTMLDivElement

const pickerShown = (): boolean =>
  Array.from(document.body.querySelectorAll('button')).some((button) =>
    button.textContent?.includes('New bot…')
  )

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  mocks.newBotDialog = null
  mocks.bots = []
  mocks.owner = null
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('HandToBotFlow search', () => {
  it('keeps the picker closed after creation and reopens with a cleared search when handover fails', async () => {
    mocks.bots = pickerBots
    act(() => root.render(<HandToBotFlow request={{ worktree, key: 1 }} />))
    fireEvent.change(screen.getByRole('combobox', { name: 'Search bots' }), {
      target: { value: 'cedar' }
    })
    fireEvent.click(screen.getByRole('button', { name: /New bot/ }))
    const { onOpenChange, onCreated } = mocks.newBotDialog!
    act(() => onOpenChange(false, madeBot))
    expect(pickerShown()).toBe(false)
    expect(document.body.querySelector('[data-new-bot-dialog]')).toBeNull()
    mocks.bots = [...mocks.bots, madeBot]
    await act(async () => onCreated!(madeBot))
    expect(pickerShown()).toBe(true)
    expect(screen.getByRole('combobox', { name: 'Search bots' })).toHaveProperty('value', '')
    expect(screen.getByRole('option', { name: 'Feature bot' }).getAttribute('aria-selected')).toBe(
      'true'
    )
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain('Feature bot')
  })

  it('skips the current owner and keeps selection separate from handing over', async () => {
    mocks.bots = pickerBots
    mocks.owner = mocks.bots[0]!
    act(() => root.render(<HandToBotFlow request={{ worktree, key: 1 }} />))
    const search = screen.getByRole('combobox', { name: 'Search bots' })
    fireEvent.change(search, { target: { value: 'aster' } })
    expect(screen.getByRole('option')).toHaveProperty('disabled', true)
    expect(search.hasAttribute('aria-activedescendant')).toBe(false)
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(screen.getByRole('button', { name: 'Hand over' })).toHaveProperty('disabled', true)
    fireEvent.change(search, { target: { value: 'bracken' } })
    fireEvent.compositionStart(search)
    fireEvent.keyDown(search, { key: 'Enter', keyCode: 229 })
    expect(screen.getByRole('option').getAttribute('aria-selected')).toBe('false')
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.compositionEnd(search)
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(screen.getByRole('option').getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.change(search, { target: { value: 'cedar' } })
    await act(async () => {
      fireEvent.keyDown(search, { key: 'Enter', metaKey: true })
    })
    expect(screen.getByRole('alert').textContent).toContain('Bracken')
  })
})
