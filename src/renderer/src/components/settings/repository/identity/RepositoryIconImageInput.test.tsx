// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  repoIconChoiceKey,
  type RepoIcon
} from '../../../../../../shared/repository/appearance/repo-icon'
import type * as RepositoryIconImageModule from './repository-icon-image'
import { RepositoryIconImageInput } from './RepositoryIconImageInput'

const pendingConversions: {
  file: File
  resolve: (icon: RepoIcon) => void
  reject: (error: unknown) => void
}[] = []

vi.mock('./repository-icon-image', async (importOriginal) => {
  const actual = await importOriginal<typeof RepositoryIconImageModule>()
  return {
    ...actual,
    repositoryIconFromImage: (file: File) =>
      new Promise<RepoIcon>((resolve, reject) => {
        pendingConversions.push({ file, resolve, reject })
      })
  }
})

afterEach(() => {
  cleanup()
  pendingConversions.length = 0
})

const uploadIcon = (): RepoIcon => ({
  type: 'image',
  source: 'upload',
  src: 'data:image/png;base64,AAAA'
})

function renderInput(onImage: (icon: RepoIcon) => Promise<boolean>) {
  return render(
    <div data-project-icon-paste="">
      <RepositoryIconImageInput iconRevision={repoIconChoiceKey(null)} onImage={onImage} />
    </div>
  )
}

async function pasteImage(): Promise<void> {
  const clipboardData = new DataTransfer()
  clipboardData.items.add(new File(['image'], 'paste.png', { type: 'image/png' }))
  const host = document.querySelector('[data-project-icon-paste]')!
  await act(async () => {
    host.dispatchEvent(new ClipboardEvent('paste', { clipboardData, cancelable: true }))
  })
}

// One macrotask turn drains the conversion's then/catch/finally microtask chain.
async function settle(
  pending: (typeof pendingConversions)[number],
  icon?: RepoIcon
): Promise<void> {
  await act(async () => {
    pending.resolve(icon ?? uploadIcon())
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

it('an upload finishing after a newer icon choice never saves the stale image', async () => {
  const onImage = vi.fn<(icon: RepoIcon) => Promise<boolean>>(async () => true)
  const { rerender } = renderInput(onImage)
  await pasteImage()
  expect(pendingConversions).toHaveLength(1)
  // Reset or picking another icon lands while the conversion is still running.
  rerender(
    <div data-project-icon-paste="">
      <RepositoryIconImageInput
        iconRevision={repoIconChoiceKey({ type: 'emoji', emoji: '🦊' })}
        onImage={onImage}
      />
    </div>
  )
  await settle(pendingConversions[0]!)
  expect(onImage).not.toHaveBeenCalled()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('an upload finishing with no newer choice keeps the existing save path', async () => {
  const onImage = vi.fn<(icon: RepoIcon) => Promise<boolean>>(async () => true)
  renderInput(onImage)
  await pasteImage()
  expect(pendingConversions).toHaveLength(1)
  await settle(pendingConversions[0]!)
  expect(onImage).toHaveBeenCalledTimes(1)
  expect(onImage.mock.calls[0]?.[0]).toEqual(uploadIcon())
  expect(screen.queryByRole('alert')).toBeNull()
})
