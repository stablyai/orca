// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { useRepositoryIssueCommand } from './use-repository-issue-command'
import { RepositoryIssueCommandSetting } from './RepositoryIssueCommandSetting'

const runtime = vi.hoisted(() => ({
  readRuntimeIssueCommand: vi.fn(),
  writeRuntimeIssueCommand: vi.fn(async () => {})
}))
vi.mock('@/runtime/repo-hooks/runtime-hooks-client', () => runtime)

function IssueCommand(): React.JSX.Element {
  const state = useRepositoryIssueCommand({
    repoId: 'repo-1',
    repoHostIdentity: 'ssh:box\0repo-1',
    selectedHostId: 'ssh:box'
  })
  return <RepositoryIssueCommandSetting {...state} />
}

function loadSavedCommand(localContent: string): () => Promise<void> {
  let answer: (result: unknown) => void = () => {}
  runtime.readRuntimeIssueCommand.mockReturnValueOnce(new Promise((r) => (answer = r)))
  return () => act(async () => answer({ status: 'ok', localContent, sharedContent: null }))
}

it('keeps a command typed while the saved one loads, and fills an untouched box', async () => {
  const firstLoad = loadSavedCommand('Saved command')
  const first = render(<IssueCommand />)
  await firstLoad()
  expect(screen.getByRole('textbox')).toHaveProperty('value', 'Saved command')
  first.unmount()

  const secondLoad = loadSavedCommand('Saved command')
  const second = render(<IssueCommand />)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'My command' } })
  await secondLoad()
  expect(screen.getByRole('textbox')).toHaveProperty('value', 'My command')
  second.unmount()
  expect(runtime.writeRuntimeIssueCommand).toHaveBeenCalledWith('ssh:box', 'repo-1', 'My command', {
    wakeWslDistro: true
  })
})

it('drops Electron IPC wrapper text from issue command save errors', async () => {
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const load = loadSavedCommand('Saved command')
    const view = render(<IssueCommand />)
    await load()
    runtime.writeRuntimeIssueCommand.mockRejectedValueOnce(
      new Error(
        "Error invoking remote method 'hooks:writeIssueCommand': Error: EACCES: permission denied"
      )
    )
    const box = screen.getByRole('textbox')
    fireEvent.change(box, { target: { value: 'Updated command' } })
    await act(async () => {
      fireEvent.blur(box)
    })
    expect(screen.getByText('EACCES: permission denied')).toBeTruthy()
    view.unmount()
  } finally {
    consoleError.mockRestore()
  }
})
