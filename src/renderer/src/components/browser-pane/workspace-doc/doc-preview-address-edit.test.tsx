// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { BrowserPage } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { buildDocPreviewDocumentIdentity } from './doc-preview-document-identity'
import { DocPreviewToolbar } from './doc-preview-toolbar'

const WORKTREE_ID = 'wt-remote-1'
const WORKTREE_ROOT = '/home/dev/repo'
const PREVIEW_ID = 'page-doc-1'
const BROWSER_WORKSPACE_ID = 'bw-1'

const initialStore = useAppStore.getState()

function seedRemoteWorkspace({
  filePath,
  worktreeRoot = WORKTREE_ROOT,
  browserUrlHistory = []
}: {
  filePath: string
  worktreeRoot?: string
  browserUrlHistory?: AppState['browserUrlHistory']
}) {
  const page: BrowserPage = {
    id: PREVIEW_ID,
    workspaceId: BROWSER_WORKSPACE_ID,
    worktreeId: WORKTREE_ID,
    url: '',
    title: 'Preview',
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 0,
    docLocation: {
      kind: 'workspace-doc',
      worktreeId: WORKTREE_ID,
      filePath
    }
  }
  const convertBrowserPage = vi.fn<AppState['convertBrowserPage']>(() => page)
  const repo: Repo = {
    id: 'repo-remote-1',
    path: worktreeRoot,
    displayName: 'repo',
    badgeColor: '#000',
    addedAt: 0,
    executionHostId: 'runtime:env-1'
  }
  const worktree = makeWorktree({
    id: WORKTREE_ID,
    repoId: repo.id,
    path: worktreeRoot,
    hostId: 'runtime:env-1',
    runtimeOwnerEnvironmentId: 'env-1'
  })
  useAppStore.setState({
    repos: [repo],
    worktreesByRepo: { [repo.id]: [worktree] },
    activeWorktreeId: WORKTREE_ID,
    browserUrlHistory,
    workspaceDocHistory: [],
    browserPagesByWorkspace: {
      [BROWSER_WORKSPACE_ID]: [page]
    },
    convertBrowserPage
  })
  return convertBrowserPage
}

function renderToolbar({
  filePath,
  worktreeRoot = WORKTREE_ROOT
}: {
  filePath: string
  worktreeRoot?: string
}) {
  const onReload = vi.fn<() => void>()
  const identity = buildDocPreviewDocumentIdentity({
    filePath,
    worktreeRoot,
    hostLabel: 'remote-dev'
  })
  const view = render(
    <TooltipProvider>
      <DocPreviewToolbar
        identity={identity}
        previewId={PREVIEW_ID}
        worktreeId={WORKTREE_ID}
        history={{
          currentUrl: '',
          canGoBack: false,
          canGoForward: false,
          goBack: vi.fn(),
          goForward: vi.fn(),
          sync: vi.fn(),
          reset: vi.fn()
        }}
        onReload={onReload}
        onHardReload={vi.fn()}
        onCopyPath={vi.fn()}
        onCopyRelativePath={vi.fn()}
        onOpenSource={vi.fn()}
        onOpenExternally={vi.fn()}
        elementTools={{
          activeIntent: null,
          onStartIntent: vi.fn(),
          disabled: false,
          grabShortcutLabel: '',
          annotationCount: 0
        }}
        markupActive={false}
        onToggleMarkup={vi.fn()}
        markupDisabled={false}
      />
    </TooltipProvider>
  )
  return { ...view, onReload }
}

function getAddressInput(): HTMLInputElement {
  const input = screen.getByRole('combobox')
  if (!(input instanceof HTMLInputElement)) {
    throw new Error('Expected combobox to be an HTMLInputElement')
  }
  return input
}

function beginAddressEdit(): HTMLInputElement {
  fireEvent.click(screen.getByRole('button', { name: 'Edit address' }))
  return getAddressInput()
}

describe('DocPreviewAddressEdit', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  afterEach(() => {
    cleanup()
    useAppStore.setState(initialStore, true)
  })

  it('reloads on unchanged Enter without converting a remote root HTML doc to a web URL', () => {
    const filePath = `${WORKTREE_ROOT}/Orca-UI-review-5.html`
    const convertBrowserPage = seedRemoteWorkspace({
      filePath,
      browserUrlHistory: [
        {
          url: 'https://orca-ui-review-5.html/',
          normalizedUrl: 'https://orca-ui-review-5.html/',
          title: 'orca-ui-review-5.html',
          lastVisitedAt: 1000,
          visitCount: 2
        }
      ]
    })
    const { onReload } = renderToolbar({ filePath })

    // Unfocused chip keeps the bare filename without a ./ prefix.
    const chip = screen.getByRole('button', { name: 'Edit address' })
    expect(chip.textContent).toContain('Orca-UI-review-5.html')
    expect(chip.textContent).not.toContain('./Orca-UI-review-5.html')

    const input = beginAddressEdit()
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(convertBrowserPage).not.toHaveBeenCalled()
    expect(onReload).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('combobox')).toBeNull()
  })

  it('prefills ./ for a remote root HTML doc and hides bogus web suggestions and inline completion', () => {
    const filePath = `${WORKTREE_ROOT}/Orca-UI-review-5.html`
    seedRemoteWorkspace({
      filePath,
      browserUrlHistory: [
        {
          url: 'https://orca-ui-review-5.html/',
          normalizedUrl: 'https://orca-ui-review-5.html/',
          title: 'orca-ui-review-5.html',
          lastVisitedAt: 1000,
          visitCount: 2
        }
      ]
    })
    renderToolbar({ filePath })

    const input = beginAddressEdit()
    expect(input.value).toBe('./Orca-UI-review-5.html')
    expect(input.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('listbox')).toBeNull()

    // Typing an explicit relative path must not inline-complete against web history either.
    const insertEvent = new InputEvent('input', { inputType: 'insertText', data: 'a' })
    fireEvent.change(input, {
      target: { value: './Orca', selectionStart: 6 },
      nativeEvent: insertEvent
    })
    expect(input.value).toBe('./Orca')
    expect(input.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it.each([
    {
      label: 'spaced filename',
      filePath: `${WORKTREE_ROOT}/My Docs/Orca UI review 5.html`,
      expectedPrefill: './My Docs/Orca UI review 5.html'
    },
    {
      label: 'nested subdirectory',
      filePath: `${WORKTREE_ROOT}/docs/review.html`,
      expectedPrefill: './docs/review.html'
    },
    {
      label: 'external absolute path',
      filePath: '/tmp/outside.html',
      expectedPrefill: '/tmp/outside.html'
    }
  ])(
    'reloads cleanly on unchanged Enter for $label without web fallback',
    ({ filePath, expectedPrefill }) => {
      const convertBrowserPage = seedRemoteWorkspace({ filePath })
      const { onReload } = renderToolbar({ filePath })

      const input = beginAddressEdit()
      expect(input.value).toBe(expectedPrefill)
      expect(input.getAttribute('aria-expanded')).toBe('false')
      expect(screen.queryByRole('listbox')).toBeNull()

      fireEvent.keyDown(input, { key: 'Enter' })

      expect(onReload).toHaveBeenCalledTimes(1)
      expect(convertBrowserPage).not.toHaveBeenCalled()
      expect(screen.queryByRole('combobox')).toBeNull()
    }
  )

  it('retargets sibling docs with ./ and Windows .\\ prefixes and keeps rejected explicit relative paths out of web fallback', () => {
    const filePath = `${WORKTREE_ROOT}/Orca-UI-review-5.html`
    const convertBrowserPage = seedRemoteWorkspace({ filePath })
    const { onReload } = renderToolbar({ filePath })

    // Retarget to sibling doc via ./
    let input = beginAddressEdit()
    fireEvent.change(input, { target: { value: './Orca-UI-review-6.html' } })
    expect(screen.queryByRole('listbox')).toBeNull()
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(convertBrowserPage).toHaveBeenCalledWith(
      PREVIEW_ID,
      {
        kind: 'workspace-doc',
        docLocation: {
          kind: 'workspace-doc',
          worktreeId: WORKTREE_ID,
          filePath: `${WORKTREE_ROOT}/Orca-UI-review-6.html`
        }
      },
      undefined
    )
    expect(onReload).not.toHaveBeenCalled()

    // Retarget to sibling doc via Windows leading .\
    convertBrowserPage.mockClear()
    input = beginAddressEdit()
    fireEvent.change(input, { target: { value: '.\\Orca-UI-review-6.html' } })
    expect(screen.queryByRole('listbox')).toBeNull()
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(convertBrowserPage).toHaveBeenCalledWith(
      PREVIEW_ID,
      {
        kind: 'workspace-doc',
        docLocation: {
          kind: 'workspace-doc',
          worktreeId: WORKTREE_ID,
          filePath: `${WORKTREE_ROOT}/Orca-UI-review-6.html`
        }
      },
      undefined
    )

    // Retarget to nested spaced uppercase .HTML doc via ./
    convertBrowserPage.mockClear()
    input = beginAddressEdit()
    fireEvent.change(input, { target: { value: './docs/My File.HTML' } })
    expect(screen.queryByRole('listbox')).toBeNull()
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(convertBrowserPage).toHaveBeenCalledWith(
      PREVIEW_ID,
      {
        kind: 'workspace-doc',
        docLocation: {
          kind: 'workspace-doc',
          worktreeId: WORKTREE_ID,
          filePath: `${WORKTREE_ROOT}/docs/My File.HTML`
        }
      },
      undefined
    )

    // Windows leading .\ pointing to the same document reloads instead of converting.
    convertBrowserPage.mockClear()
    input = beginAddressEdit()
    fireEvent.change(input, { target: { value: '.\\Orca-UI-review-5.html' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onReload).toHaveBeenCalledTimes(1)
    expect(convertBrowserPage).not.toHaveBeenCalled()

    // Rejected explicit relative paths stay in edit mode and never leak to web navigation or search.
    onReload.mockClear()
    input = beginAddressEdit()
    for (const invalidPath of ['./../escape.html', './foo.html#sec', '.\\..\\escape.html']) {
      fireEvent.change(input, { target: { value: invalidPath } })
      expect(screen.queryByRole('listbox')).toBeNull()
      fireEvent.keyDown(input, { key: 'Enter' })
      expect(convertBrowserPage).not.toHaveBeenCalled()
      expect(onReload).not.toHaveBeenCalled()
      expect(screen.getByRole('combobox')).toBe(input)
    }
  })

  it('converts to a web tab and restores suggestions when replaced with a web URL', () => {
    const filePath = `${WORKTREE_ROOT}/Orca-UI-review-5.html`
    const convertBrowserPage = seedRemoteWorkspace({ filePath })
    const { onReload } = renderToolbar({ filePath })

    let input = beginAddressEdit()
    act(() => {
      fireEvent.change(input, { target: { value: 'https://example.com/' } })
    })
    expect(input.getAttribute('aria-expanded')).toBe('true')
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(convertBrowserPage).toHaveBeenCalledWith(PREVIEW_ID, {
      kind: 'web',
      url: 'https://example.com/'
    })
    expect(onReload).not.toHaveBeenCalled()

    convertBrowserPage.mockClear()
    input = getAddressInput()
    fireEvent.change(input, { target: { value: 'localhost:3000' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(convertBrowserPage).toHaveBeenCalledWith(PREVIEW_ID, {
      kind: 'web',
      url: 'http://localhost:3000/'
    })
  })
})
