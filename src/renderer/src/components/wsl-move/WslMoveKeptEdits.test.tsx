// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppSessionPersistence } from '@/app-shell/storage/use-app-session-persistence'
import { useAppStore } from '@/store'
import WslMoveKeptEdits from './WslMoveKeptEdits'

const TEXT = 'typed before the move'
const opened = vi.hoisted(() => vi.fn())
// Creating the new file needs a host; the tab it opens is what counts here.
vi.mock('@/components/editor/model-lifetime/retention/closed-unsaved-files-toast', () => ({
  reopenClosedUnsavedFiles: async (files: readonly { content: string }[]) => {
    for (const { content } of files) {
      opened(content)
    }
    return []
  }
}))

let listed = true
let sent = ''
let onDisk = ''
let onDiskAtAnswer = ''
const answer = vi.fn(async () => {
  onDiskAtAnswer = onDisk
})

/** The card in an app that saves its session as the real one does. */
function AppWithCard(): React.JSX.Element {
  useAppSessionPersistence()
  return <WslMoveKeptEdits />
}

beforeEach(() => {
  listed = true
  sent = ''
  onDisk = ''
  onDiskAtAnswer = ''
  const session = {
    get: async () => {
      throw new Error('unused')
    },
    patch: async (...args: unknown[]) => {
      sent += JSON.stringify(args)
    },
    flush: async () => {
      onDisk = sent
    }
  }
  vi.stubGlobal('api', {
    session,
    ui: { onWindowCloseRequested: () => () => {} },
    wslMove: {
      listKeptEdits: async () =>
        [
          {
            id: 'kept',
            projectName: 'app',
            environmentId: 'wsl:Ubuntu',
            file: {
              filePath: '/home/dev/app/a.txt',
              relativePath: 'a.txt',
              worktreeId: 'app::/home/dev/app',
              language: 'plaintext',
              runtimeEnvironmentId: 'wsl:Ubuntu',
              dirtyDraftContent: TEXT
            }
          }
        ].filter(() => listed)
    }
  })
  opened.mockImplementation((content: string) =>
    useAppStore.setState({
      openFiles: [
        {
          id: 'recovered',
          filePath: '/home/dev/local/a (recovered).txt',
          relativePath: 'a (recovered).txt',
          worktreeId: 'local::/home/dev/local',
          language: 'plaintext',
          mode: 'edit',
          isDirty: true
        }
      ],
      editorDrafts: { recovered: content }
    })
  )
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('answers no opened text while the start could not load the session, and does once it is saved', async () => {
  const error = vi.spyOn(toast, 'error').mockReturnValue('toast')
  useAppStore.setState({
    workspaceSessionReady: true,
    hydrationSucceeded: false,
    runtimeEnvironmentCatalogHydrated: true,
    updateSettingsOrThrow: answer
  })
  render(<AppWithCard />)
  fireEvent.click(await screen.findByRole('button', { name: 'Open' }))
  await waitFor(() => expect(error).toHaveBeenCalledOnce())
  expect(answer).not.toHaveBeenCalled()

  useAppStore.setState({ hydrationSucceeded: true })
  fireEvent.click(await screen.findByRole('button', { name: 'Open' }))
  await waitFor(() => expect(answer).toHaveBeenCalledWith({ wslMoveKeptEditsAnswered: ['kept'] }))
  expect(onDiskAtAnswer).toContain(TEXT)
  expect(opened).toHaveBeenCalledOnce()
})

it('says where an edit went that its host took over while the notice was on screen', async () => {
  const info = vi.spyOn(toast, 'info').mockReturnValue('toast')
  useAppStore.setState({
    workspaceSessionReady: true,
    hydrationSucceeded: true,
    runtimeEnvironmentCatalogHydrated: true,
    updateSettingsOrThrow: answer
  })
  render(<AppWithCard />)
  const open = await screen.findByRole('button', { name: 'Open' })
  listed = false
  fireEvent.click(open)
  await waitFor(() => expect(info).toHaveBeenCalledOnce())
  expect(opened).not.toHaveBeenCalled()
})
