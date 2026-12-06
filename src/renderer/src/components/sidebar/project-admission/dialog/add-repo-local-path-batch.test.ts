// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { resetLocalFolderAdds, useDroppedLocalPathAutoAdd } from './add-repo-local-path-batch'

function renderDrop() {
  let answerOffer = (_held: boolean): void => {}
  const offerWslHost = vi.fn(
    () =>
      new Promise<boolean>((done) => {
        answerOffer = done
      })
  )
  const addPath = vi.fn(async () => undefined)
  const dropped: { current: string | null } = { current: null }
  const picked: { current: readonly string[] | null } = { current: null }
  const refs = {
    localAddGenRef: { current: 0 },
    droppedLocalPathHandledRef: dropped,
    pickedLocalPathsHandledRef: picked
  }
  renderHook(() =>
    useDroppedLocalPathAutoAdd({
      isOpen: true,
      droppedLocalPath: 'C:\\repo',
      droppedLocalPathHandledRef: refs.droppedLocalPathHandledRef,
      localAddGenRef: refs.localAddGenRef,
      offerWslHost,
      addPath
    })
  )
  return { refs, addPath, answerOffer: (held: boolean) => answerOffer(held) }
}

describe('a folder dropped onto the sidebar', () => {
  it('is still added when the selected host settles while the offer is pending', async () => {
    const drop = renderDrop()
    resetLocalFolderAdds(
      { settled: true },
      drop.refs,
      () => {},
      () => {}
    )
    await act(async () => drop.answerOffer(false))
    expect(drop.addPath).toHaveBeenCalledWith('C:\\repo', 'local_folder_picker')
  })

  it('is dropped when the user chooses another host while the offer is pending', async () => {
    const drop = renderDrop()
    resetLocalFolderAdds(
      { settled: false },
      drop.refs,
      () => {},
      () => {}
    )
    await act(async () => drop.answerOffer(false))
    expect(drop.addPath).not.toHaveBeenCalled()
  })
})
