import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  SESSION_TABS_FOLDER_LABELS_RUNTIME_CAPABILITY,
  SESSION_TABS_FOLDERS_RUNTIME_CAPABILITY
} from '../../../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'

const mocks = vi.hoisted(
  (): {
    capabilities: string[] | null
    send: ReturnType<typeof vi.fn>
    toast: ReturnType<typeof vi.fn>
  } => ({ capabilities: null, send: vi.fn(() => true), toast: vi.fn() })
)

vi.mock('sonner', () => ({ toast: { error: mocks.toast } }))
vi.mock('@/runtime/workspace-layout/commands/layout-owner-command', () => ({
  sendLayoutCommandToOwner: mocks.send
}))
vi.mock('@/lib/workspace/ownership/resolve-owner', () => ({
  runtimeEnvironmentIdUnlessTwin: () => 'server-1'
}))
vi.mock('@/store/slices/runtime-status/views/runtime-status-owner', () => ({
  readRuntimeHostStatusEntry: () => undefined
}))
vi.mock('../../../../../shared/remote-runtime/host-status/runtime-host-status', () => ({
  lastVerifiedRuntimeStatus: () =>
    mocks.capabilities ? { capabilities: mocks.capabilities } : undefined
}))

import { sendTabFolderCommand } from './tab-folder-commands'

type Command = Parameters<typeof sendTabFolderCommand>[1]

const update = { type: 'updateTabFolder', groupId: 'g', folderId: 'f' } as const
const commands: Command[] = [
  { ...update, name: 'Build' },
  { ...update, collapsed: true },
  { type: 'moveTabs', toGroupId: 'g', moves: [] }
]

function sends(command: Command): boolean {
  mocks.send.mockClear()
  mocks.toast.mockClear()
  sendTabFolderCommand('w', command)
  const sent = mocks.send.mock.calls.length === 1
  // Never silent: a command that was not sent says so.
  expect(mocks.toast).toHaveBeenCalledTimes(sent ? 0 : 1)
  return sent
}

describe('tab folder commands to a paired server', () => {
  beforeEach(() => {
    mocks.capabilities = null
  })

  it('sends collapses and folder moves only to a server known to keep them', () => {
    mocks.capabilities = [SESSION_TABS_FOLDERS_RUNTIME_CAPABILITY]
    expect(commands.map(sends)).toEqual([true, false, false])
    mocks.capabilities.push(SESSION_TABS_FOLDER_LABELS_RUNTIME_CAPABILITY)
    expect(commands.map(sends)).toEqual([true, true, true])
  })

  it('leaves an unverified server to refuse what it does not know, but not to drop it silently', () => {
    expect(commands.map(sends)).toEqual([true, false, false])
  })
})
