// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import type { ReactNode } from 'react'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { ClaudeArtifactRecord } from '../../../../shared/artifacts/claude-artifacts'

type PageMocks = {
  authStatus: Record<string, unknown>
  confirm: Mock
  rpc: Mock
  activeTarget: { kind: 'local' } | { kind: 'environment'; environmentId: string }
}

const mocks = vi.hoisted<PageMocks>(() => ({
  authStatus: { state: 'signed-out', configured: true },
  confirm: vi.fn(),
  rpc: vi.fn(),
  activeTarget: { kind: 'local' }
}))

vi.mock('@/components/dismiss/confirmation/confirmation-dialog-context', () => ({
  useConfirmationDialog: () => mocks.confirm
}))
vi.mock('@/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipContent: ({ children }: { children: ReactNode }) => <div>{children}</div>
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: mocks.rpc }))
vi.mock('@/runtime/rpc/targets/use-worktree-runtime-target', () => ({
  useActiveWorkspaceOwnerTarget: () => mocks.activeTarget
}))
vi.mock('@/store', () => ({
  useAppStore: Object.assign(
    (selector: (state: Record<string, unknown>) => unknown) => selector(storeState()),
    { getState: storeState, subscribe: () => () => {} }
  )
}))

// Stable references: a fresh function per read would rerun the page's load effects forever.
const STABLE_STATE = {
  closeArtifactsPage: vi.fn(),
  refreshCurrentTopoProfileAuth: vi.fn(),
  settings: { artifactSharingEnabled: true },
  updateSettings: vi.fn(),
  openSettingsPage: vi.fn(),
  openSettingsTarget: vi.fn(),
  worktreesByRepo: {},
  folderWorkspaces: [],
  tabsByWorktree: {}
}

function storeState(): Record<string, unknown> {
  return { ...STABLE_STATE, topoProfileAuthStatus: mocks.authStatus }
}

import { publishClaudeArtifactChanges } from '../claude-artifact-panel/claude-artifact-changes'
import ArtifactsPage from './ArtifactsPage'

function record(
  id: string,
  title: string,
  updatedAt = '2026-12-06T12:00:00.000Z'
): ClaudeArtifactRecord {
  return {
    id,
    artifactUrl: `https://claude.ai/artifact/${id}`,
    title,
    typeUrl: null,
    renderMode: 'claude-viewer',
    origin: { surface: 'chat', worktreeId: null, paneKey: null, agentSessionId: null },
    versions: [],
    createdAt: updatedAt,
    updatedAt
  }
}

type Pages = Record<string, { records: ClaudeArtifactRecord[]; nextCursor?: string }>

function serve(byHost: Record<string, Pages>): void {
  mocks.rpc.mockImplementation(
    async (
      target: { kind: string; environmentId?: string },
      method: string,
      params: { cursor?: string; id?: string }
    ) => {
      const host = target.kind === 'local' ? 'local' : target.environmentId!
      if (method === 'artifacts.claude.list') {
        return byHost[host]?.[params.cursor ?? ''] ?? { records: [] }
      }
      if (method === 'artifacts.claude.delete') {
        return { status: 'ok', value: undefined }
      }
      throw new Error(`unexpected ${method}`)
    }
  )
}

describe('ArtifactsPage with Claude artifacts', () => {
  beforeEach(() => {
    mocks.authStatus = { state: 'signed-out', configured: true }
    mocks.activeTarget = { kind: 'local' }
    mocks.confirm.mockReset()
    mocks.rpc.mockReset()
  })
  afterEach(cleanup)

  it('lists Claude artifacts without a Topo account, page by page', async () => {
    serve({
      local: {
        '': { records: [record('ClaudeFirst00001', 'Primera')], nextCursor: 'c2' },
        c2: { records: [record('ClaudeSecond0001', 'Segunda', '2026-12-01T00:00:00.000Z')] }
      }
    })
    render(<ArtifactsPage />)
    expect(await screen.findByRole('button', { name: /Primera/ })).toBeInTheDocument()
    expect(screen.queryByText('Sign in to Topo')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }))
    expect(await screen.findByRole('button', { name: /Segunda/ })).toBeInTheDocument()
    expect(mocks.rpc).toHaveBeenCalledWith(
      { kind: 'local' },
      'artifacts.claude.list',
      { cursor: 'c2' },
      expect.anything()
    )
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
  })

  it('also lists the active workspace host', async () => {
    mocks.activeTarget = { kind: 'environment', environmentId: 'env-1' }
    serve({
      local: { '': { records: [record('ClaudeLocal00001', 'Local')] } },
      'env-1': { '': { records: [record('ClaudeRemote0001', 'Remoto')] } }
    })
    render(<ArtifactsPage />)
    expect(await screen.findByRole('button', { name: /Remoto/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Local/ })).toBeInTheDocument()
  })

  it('reloads when the host reports a change', async () => {
    const pages: Pages = { '': { records: [record('ClaudeFirst00001', 'Primera')] } }
    serve({ local: pages })
    render(<ArtifactsPage />)
    await screen.findByRole('button', { name: /Primera/ })
    pages[''] = {
      records: [
        record('ClaudeNewer00001', 'Nueva', '2026-12-07T00:00:00.000Z'),
        record('ClaudeFirst00001', 'Primera')
      ]
    }
    act(() => {
      publishClaudeArtifactChanges(
        { seq: 1, changes: [{ seq: 1, recordId: 'ClaudeNewer00001', kind: 'created' }] },
        { kind: 'local' }
      )
    })
    expect(await screen.findByRole('button', { name: /Nueva/ })).toBeInTheDocument()
  })

  it('deletes a Claude artifact only after confirming', async () => {
    serve({ local: { '': { records: [record('ClaudeFirst00001', 'Primera')] } } })
    mocks.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    render(<ArtifactsPage />)
    const name = await screen.findByRole('button', { name: 'Primera' })
    const row = name.closest<HTMLElement>('.grid')!

    const deleteFromMenu = async (): Promise<void> => {
      await userEvent.click(within(row).getByRole('button', { name: 'Artifact actions' }))
      await userEvent.click(screen.getByRole('menuitem', { name: 'Delete artifact' }))
    }
    await deleteFromMenu()
    expect(mocks.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Delete artifact?', confirmVariant: 'destructive' })
    )
    expect(mocks.rpc).not.toHaveBeenCalledWith(
      expect.anything(),
      'artifacts.claude.delete',
      expect.anything(),
      expect.anything()
    )

    await deleteFromMenu()
    await waitFor(() =>
      expect(mocks.rpc).toHaveBeenCalledWith(
        { kind: 'local' },
        'artifacts.claude.delete',
        { id: 'ClaudeFirst00001' },
        expect.anything()
      )
    )
    await waitFor(() => expect(screen.queryByText('Primera')).toBeNull())
  })
})
