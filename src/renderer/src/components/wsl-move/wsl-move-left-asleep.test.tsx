// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type {
  WslMovePreview,
  WslMoveResult
} from '../../../../shared/wsl-move/wsl-move-driver-types'
import { useAppStore } from '@/store'
import { WslMoveResultBody } from './WslMoveResultBody'
import { closeWslMoveDialog } from './wsl-move-dialog-close'
import {
  getWslMoveDialog,
  openWslMoveDialog,
  reviewWslMoveAgain,
  startWslMove
} from './wsl-move-dialog-store'

const PREVIEW: WslMovePreview = {
  outcome: 'ready',
  distro: 'Ubuntu',
  repoIds: ['api'],
  folderWorkspaceIds: [],
  heldByHost: [],
  changed: [],
  refused: [],
  blockers: []
}
const refused = (putToSleepWorkspaceIds?: string[]): WslMoveResult => ({
  outcome: 'refused',
  code: 'wsl_move_terminals_blocked',
  ...(putToSleepWorkspaceIds ? { putToSleepWorkspaceIds } : {})
})

function saysLeftAsleep(): boolean {
  const dialog = getWslMoveDialog()
  if (dialog.stage !== 'result') {
    throw new Error(`Expected a result, got ${dialog.stage}`)
  }
  const noop = (): void => {}
  const { queryByTestId } = render(
    <WslMoveResultBody
      distro="Ubuntu"
      result={dialog.result}
      blockers={[]}
      reload="idle"
      onReload={noop}
      onReview={noop}
      onClose={noop}
    />
  )
  const shown = queryByTestId('wsl-move-left-asleep') !== null
  cleanup()
  return shown
}

async function openAndStart(...results: WslMoveResult[]): Promise<void> {
  const start = vi.fn()
  for (const result of results) {
    start.mockResolvedValueOnce(result)
  }
  Object.assign(window, {
    api: {
      wslMove: {
        preview: async () => PREVIEW,
        start,
        onProgress: () => () => {},
        listUnfinished: async () => []
      }
    }
  })
  await openWslMoveDialog({ distro: 'Ubuntu' })
  await startWslMove()
}

afterEach(() => {
  closeWslMoveDialog()
  useAppStore.setState({ activeWorkspaceKey: null, activeWorktreeId: null })
})

it('names terminals left asleep, but not those of the open workspace, which started again', async () => {
  useAppStore.setState({ activeWorktreeId: 'wt-open' })
  await openAndStart(refused(['wt-open']))
  expect(saysLeftAsleep()).toBe(false)
  await reviewWslMoveAgain()
  await openAndStart(refused(['wt-open', 'wt-other']))
  expect(saysLeftAsleep()).toBe(true)
})

it('still says so when a second try is refused, until the dialog is closed', async () => {
  await openAndStart(refused(['wt-other']), refused(), refused())
  await reviewWslMoveAgain()
  await startWslMove()
  expect(saysLeftAsleep()).toBe(true)
  closeWslMoveDialog()
  await openWslMoveDialog({ distro: 'Ubuntu' })
  await startWslMove()
  expect(saysLeftAsleep()).toBe(false)
})
