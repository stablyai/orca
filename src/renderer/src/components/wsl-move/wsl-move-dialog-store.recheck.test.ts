import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WslMovePreview } from '../../../../shared/wsl-move/wsl-move-driver-types'

vi.mock('./wsl-move-slept-pane-bindings', () => ({ collectWslMoveSleptPaneBindings: () => [] }))

import {
  getWslMoveDialog,
  openWslMoveDialog,
  recheckWslMove,
  setWslMoveDialog
} from './wsl-move-dialog-store'

const IDS = ['mapapp', 'mapapp2', 'mapapp3', 'mapapp4', 'mapapp5']
function ready(repoIds: string[]): WslMovePreview {
  return {
    outcome: 'ready',
    distro: 'orca-qa-g16',
    repoIds,
    folderWorkspaceIds: [],
    changed: [],
    heldByHost: [],
    refused: [],
    blockers: []
  }
}
// What a host still booting answers: the whole-distro preview refused, so nothing is listed.
const NOT_READY: WslMovePreview = {
  outcome: 'refused',
  code: 'wsl_move_unavailable',
  detail: 'preview-failed'
}
const preview = vi.fn<(request: { repoIds?: string[] }) => Promise<WslMovePreview>>()

beforeEach(() => {
  vi.stubGlobal('window', { api: { wslMove: { preview } } })
})

afterEach(() => {
  vi.unstubAllGlobals()
  preview.mockReset()
  setWslMoveDialog({ stage: 'closed' })
})

describe('checking a refused move again', () => {
  it('keeps the one project the dialog was opened for, not every project of the distro', async () => {
    preview.mockResolvedValueOnce(NOT_READY)
    await openWslMoveDialog({ distro: 'orca-qa-g16', only: { kind: 'repo', id: 'mapapp3' } })
    expect(getWslMoveDialog()).toMatchObject({ stage: 'preview', selected: [] })

    // The host is ready now: the distro lists all five, and the selection is checked alone.
    preview.mockImplementation(async (request) =>
      ready(request.repoIds && request.repoIds.length > 0 ? request.repoIds : IDS)
    )
    await recheckWslMove()
    const dialog = getWslMoveDialog()
    expect(dialog).toMatchObject({
      stage: 'preview',
      selected: [{ kind: 'repo', id: 'mapapp3' }]
    })
    expect(preview).toHaveBeenLastCalledWith(
      expect.objectContaining({ repoIds: ['mapapp3'], folderWorkspaceIds: [] })
    )
  })

  it('opened for the whole distro, still checks every project', async () => {
    preview.mockResolvedValueOnce(NOT_READY)
    await openWslMoveDialog({ distro: 'orca-qa-g16' })
    preview.mockResolvedValue(ready(IDS))
    await recheckWslMove()
    expect(getWslMoveDialog()).toMatchObject({
      stage: 'preview',
      selected: IDS.map((id) => ({ kind: 'repo', id }))
    })
  })
})
