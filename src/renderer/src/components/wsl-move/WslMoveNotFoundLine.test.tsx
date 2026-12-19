// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WslMoveNewDistroProject } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'

const store = vi.hoisted(() => ({
  fetchWslMovedProjects: vi.fn(async () => {})
}))
vi.mock('@/store', () => ({ useAppStore: { getState: () => store } }))

import { WslMoveNotFoundLine } from './WslMoveNotFoundLine'

const userAction = vi.fn(async () => null)
const project = (id: string, folder: 'missing' | 'present', kind: 'repo' | 'folder' = 'repo') =>
  ({ kind, id, name: id, path: `/home/dev/${id}`, folder }) satisfies WslMoveNewDistroProject

beforeEach(() => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the line calls only orchestratorUserAction.
  window.api = { wslMove: { orchestratorUserAction: userAction } } as unknown as typeof window.api
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('the line naming what a replaced distro’s host could not re-take', () => {
  it('removes the missing ones only after a confirm that says their chats are hidden too', async () => {
    render(
      <WslMoveNotFoundLine
        distro="Ubuntu"
        projects={[project('gone', 'missing'), { ...project('old', 'missing'), removed: true }]}
      />
    )
    expect(screen.getByText("1 project wasn't found in the new Ubuntu: gone")).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Remove from Orca' }))
    expect(userAction).not.toHaveBeenCalled()
    expect(screen.getByText(/read-only chats on this computer are hidden/)).toBeTruthy()
    const confirm = screen.getAllByRole('button', { name: 'Remove from Orca' }).at(-1)!
    await act(async () => fireEvent.click(confirm))
    expect(userAction).toHaveBeenCalledWith({ distro: 'Ubuntu', action: 'remove-not-found' })
    expect(store.fetchWslMovedProjects).toHaveBeenCalled()
  })

  it('shows nothing once every project was removed or added', () => {
    const { container } = render(
      <WslMoveNotFoundLine
        distro="Ubuntu"
        projects={[
          { ...project('a', 'missing'), removed: true },
          { ...project('b', 'present'), added: true }
        ]}
      />
    )
    expect(container.textContent).toBe('')
  })
})
