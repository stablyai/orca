// @vitest-environment happy-dom
// A movable project beside one refused for a disconnected drive: "Not moving" says to choose
// Check again, so the button shows, and it checks the whole distro again.
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WslMovePreview } from '../../../../shared/wsl-move/wsl-move-driver-types'

vi.mock('@/store/index', () => ({ useAppStore: { getState: () => ({}) } }))
vi.mock('./wsl-move-slept-pane-bindings', () => ({ collectWslMoveSleptPaneBindings: () => [] }))

const { WslMovePreviewBody } = await import('./WslMovePreviewBody')
const { checkWslMoveAgain, getWslMoveDialog, openWslMoveDialog, setWslMoveSelection } =
  await import('./wsl-move-dialog-store')

afterEach(cleanup)

const ready = (repoIds: string[], refused: string[]): WslMovePreview => ({
  outcome: 'ready',
  distro: 'Ubuntu',
  repoIds,
  folderWorkspaceIds: [],
  heldByHost: [],
  changed: [],
  refused: refused.map((id) => ({ kind: 'repo', id, reason: 'mapped-drive-unverifiable' })),
  blockers: []
})

describe('Check again beside a refused mapped-drive project', () => {
  it('shows the button when only "Not moving" refusals ask for it', () => {
    const noop = (): void => {}
    const { queryByRole } = render(
      <WslMovePreviewBody
        distro="Ubuntu"
        rows={[{ kind: 'repo', id: 'healthy', name: 'healthy' }]}
        selected={[{ kind: 'repo', id: 'healthy' }]}
        counts={null}
        preview={ready(['healthy'], ['drive'])}
        notMoving={[{ name: 'drive', why: 'then choose Check again.' }]}
        notMovingRefused
        blockers={[]}
        onToggle={noop}
        onSkip={noop}
        onRecheck={noop}
        onStart={noop}
        onClose={noop}
      />
    )
    expect(queryByRole('button', { name: 'Check again' })).not.toBeNull()
  })

  it('keeps Check again usable after the last project is unchecked', () => {
    const noop = (): void => {}
    const { getByRole } = render(
      <WslMovePreviewBody
        distro="Ubuntu"
        rows={[{ kind: 'repo', id: 'healthy', name: 'healthy' }]}
        selected={[]}
        counts={null}
        preview={null}
        notMoving={[{ name: 'drive', why: 'then choose Check again.' }]}
        notMovingRefused
        blockers={[]}
        onToggle={noop}
        onSkip={noop}
        onRecheck={noop}
        onStart={noop}
        onClose={noop}
      />
    )
    expect(getByRole('button', { name: 'Check again' }).hasAttribute('disabled')).toBe(false)
  })

  it('checks the whole distro again and selects the reconnected project', async () => {
    const preview = vi
      .fn()
      .mockResolvedValueOnce(ready(['healthy'], ['drive']))
      .mockResolvedValue(ready(['healthy', 'drive'], []))
    Object.assign(window, { api: { wslMove: { preview } } })
    await openWslMoveDialog({ distro: 'Ubuntu' })
    await checkWslMoveAgain()
    const dialog = getWslMoveDialog()
    expect(dialog.stage === 'preview' && dialog.distroPreview.refused).toEqual([])
    expect(dialog.stage === 'preview' && dialog.selected.map((ref) => ref.id)).toEqual([
      'healthy',
      'drive'
    ])
  })

  it('keeps an unchecked project unchecked when a check of the distro fails in between', async () => {
    const distroAnswers = [
      ready(['healthy', 'other'], ['drive']),
      new Error('host unreachable'),
      ready(['healthy', 'other', 'drive'], [])
    ]
    const preview = vi.fn(async (request: { repoIds?: string[] }) => {
      if (request.repoIds) {
        return ready(request.repoIds, [])
      }
      const next = distroAnswers.shift()
      if (next instanceof Error) {
        throw next
      }
      return next
    })
    Object.assign(window, { api: { wslMove: { preview } } })
    await openWslMoveDialog({ distro: 'Ubuntu' })
    setWslMoveSelection([{ kind: 'repo', id: 'healthy' }])
    await checkWslMoveAgain()
    await checkWslMoveAgain()
    const dialog = getWslMoveDialog()
    expect(dialog.stage === 'preview' && dialog.selected.map((ref) => ref.id)).toEqual([
      'healthy',
      'drive'
    ])
  })

  it('keeps the listed projects when the distro is now too large to move at once', async () => {
    const tooLarge: WslMovePreview = { outcome: 'refused', code: 'wsl_move_manifest_too_large' }
    const preview = vi
      .fn()
      .mockResolvedValueOnce(ready(['healthy'], ['drive']))
      .mockResolvedValueOnce(tooLarge)
      .mockResolvedValue(ready(['healthy'], []))
    Object.assign(window, { api: { wslMove: { preview } } })
    await openWslMoveDialog({ distro: 'Ubuntu' })
    await checkWslMoveAgain()
    const dialog = getWslMoveDialog()
    expect(dialog.stage === 'preview' && dialog.candidates.repoIds).toEqual(['healthy'])
    expect(dialog.stage === 'preview' && dialog.selected.map((ref) => ref.id)).toEqual(['healthy'])
  })
})
