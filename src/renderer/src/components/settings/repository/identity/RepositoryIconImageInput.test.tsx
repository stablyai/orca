// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  repoIconChoiceKey,
  type RepoIcon
} from '../../../../../../shared/repository/appearance/repo-icon'
import type * as RepositoryIconImageModule from './repository-icon-image'
import { makeRepo } from '../../../worktree-jump/worktree-jump-palette-test-fixtures'
import { TooltipProvider } from '../../../ui/tooltip'
import { RepositoryIconPicker } from './RepositoryIconPicker'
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

const favicon = (domain: string): RepoIcon => ({
  type: 'image',
  source: 'favicon',
  src: `https://www.google.com/s2/favicons?domain=${domain}&sz=64`
})

function renderInput(onImage: (icon: RepoIcon) => Promise<boolean>, icon: RepoIcon | null = null) {
  return render(
    <div data-project-icon-paste="">
      <RepositoryIconImageInput iconRevision={repoIconChoiceKey(icon)} onImage={onImage} />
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

it('an upload finishing after a same-length favicon change never saves the stale image', async () => {
  const onImage = vi.fn<(icon: RepoIcon) => Promise<boolean>>(async () => true)
  const { rerender } = renderInput(onImage, favicon('example.com'))
  await pasteImage()
  expect(pendingConversions).toHaveLength(1)
  rerender(
    <div data-project-icon-paste="">
      <RepositoryIconImageInput
        iconRevision={repoIconChoiceKey(favicon('example.org'))}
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

it('resetting an already-default icon discards an image still being decoded', async () => {
  const repo = { ...makeRepo(), repoIcon: null }
  const update = vi.fn(async () => true)
  render(
    <TooltipProvider>
      <RepositoryIconPicker repo={repo} updateRepo={update} />
    </TooltipProvider>
  )
  fireEvent.keyDown(screen.getByRole('tab', { name: 'Avatar' }), { key: 'Enter' })
  await pasteImage()
  expect(pendingConversions).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: 'Reset' }))
  await settle(pendingConversions[0]!)
  expect(update.mock.calls).toEqual([[repo.id, { repoIcon: null }]])
})
