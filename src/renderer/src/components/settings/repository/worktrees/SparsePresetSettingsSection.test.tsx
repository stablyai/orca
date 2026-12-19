// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SparsePresetSettingsSection } from './SparsePresetSettingsSection'

const { saveSparsePreset, fetchSparsePresets, removeSparsePreset } = vi.hoisted(() => ({
  saveSparsePreset: vi.fn(),
  fetchSparsePresets: vi.fn(),
  removeSparsePreset: vi.fn()
}))

vi.mock('@/store/use-app-store-keys', () => ({
  useAppStoreKey: () => ({ id: 'repo-1', path: '/repo', displayName: 'repo' }),
  useAppStoreEntry: (key: string) => {
    if (key === 'sparsePresetsByRepo') {
      return []
    }
    if (key === 'sparsePresetsLoadStatusByRepo') {
      return 'loaded'
    }
    return undefined
  }
}))

vi.mock('@/store/actions', () => ({
  appStoreActions: {
    fetchSparsePresets,
    saveSparsePreset,
    removeSparsePreset
  }
}))

vi.mock('../../../sparse/SparsePresetInlineEditor', () => ({
  SparsePresetInlineEditor: ({
    onDraftChange,
    onSave
  }: {
    onDraftChange: (draft: { mode: 'new'; name: string; directoriesText: string }) => void
    onSave: () => void
  }) => (
    <div>
      <button
        type="button"
        onClick={() => onDraftChange({ mode: 'new', name: 'Core', directoriesText: 'src\n' })}
      >
        Fill draft
      </button>
      <button type="button" onClick={onSave}>
        Save preset
      </button>
    </div>
  )
}))

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

beforeEach(() => {
  saveSparsePreset.mockReset()
  fetchSparsePresets.mockReset()
  removeSparsePreset.mockReset()
})

afterEach(cleanup)

describe('SparsePresetSettingsSection double-submit guard', () => {
  it('calls saveSparsePreset only once on synchronous double submit', async () => {
    const pending = deferred<boolean>()
    saveSparsePreset.mockReturnValue(pending.promise)

    render(<SparsePresetSettingsSection repoId="repo-1" />)

    fireEvent.click(screen.getByRole('button', { name: /New preset|Add preset/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }))
    const saveButton = screen.getByRole('button', { name: 'Save preset' })

    act(() => {
      fireEvent.click(saveButton)
      fireEvent.click(saveButton)
    })

    expect(saveSparsePreset).toHaveBeenCalledTimes(1)

    await act(async () => {
      pending.resolve(true)
      await pending.promise
    })
  })
})
