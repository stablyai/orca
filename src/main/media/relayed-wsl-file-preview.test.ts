// A worktree on a WSL host relayed through a paired machine: opening its video in the editor, or
// previewing its Markdown in the browser pane, failed with "Unknown environment: relayed-wsl:…".
// Both read through callRuntimeEnvironment, which now sends such reads on the machine's relay.
import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY } from '../../shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { toRelayedWslHostEnvironmentId } from '../../shared/remote-runtime/relay/relayed-wsl-host-id'

const { snapshots, sent, tooLarge, listedIdle } = vi.hoisted(() => ({
  // No idle mark: the machine hasn't listed the host yet (a restore at launch), or stopped it idle
  // since its last list. Only a call's own tag keeps it from booting the host.
  listedIdle: { value: false },
  snapshots: new Map<string, unknown>(),
  // The host refuses a whole-file preview read, so the reader pages it.
  tooLarge: { value: false },
  sent: new Array<{ method: string; envelope: unknown; send: { idlePassive?: boolean } }>()
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/data' },
  protocol: { handle: () => {}, registerSchemesAsPrivileged: () => {} }
}))
vi.mock('../ipc/runtime-environments/connections/runtime-environment-request-connections', () => ({
  getRuntimeEnvironmentStatusSnapshot: (id: string) => snapshots.get(id) ?? null
}))
vi.mock('../ipc/runtime-environments/connections/runtime-environment-relay-link', () => ({
  clearRelayDialHolds: () => {}
}))
vi.mock('../ipc/runtime-environments/relayed-wsl/relayed-wsl-host-idle-marks', () => ({
  isRelayedWslHostListedIdle: () => listedIdle.value,
  clearRelayedWslHostIdleMark: () => {}
}))
vi.mock('../ipc/runtime-environments/relayed-wsl/relayed-wsl-host-connection', () => ({
  relayedWslHostConnection: () => ({
    request: async (
      method: string,
      params: { offset?: number; length?: number; pathText?: string },
      _timeoutMs: number,
      envelope: unknown,
      _signal: unknown,
      send: { idlePassive?: boolean }
    ) => {
      sent.push({ method, envelope, send })
      if (
        tooLarge.value &&
        (method === 'files.readDocPreview' || method === 'files.readTerminalArtifactPreview')
      ) {
        return { id: 'r', ok: false, error: { code: 'file_too_large', message: 'file_too_large' } }
      }
      const bytes = Buffer.from('....ftypisom')
      const result =
        method === 'files.stat' || method === 'files.statTerminalArtifact'
          ? { size: bytes.byteLength, isDirectory: false, mtime: 1 }
          : method === 'files.readChunk' || method === 'files.readTerminalArtifactChunk'
            ? (() => {
                const chunk = bytes.subarray(
                  params.offset ?? 0,
                  (params.offset ?? 0) + (params.length ?? 0)
                )
                return {
                  contentBase64: chunk.toString('base64'),
                  bytesRead: chunk.byteLength,
                  eof: true
                }
              })()
            : method === 'files.resolveTerminalPath'
              ? {
                  absolutePath: String(params.pathText),
                  openTarget: {
                    kind: 'absolute-file',
                    grantId: 'grant-1',
                    absolutePath: String(params.pathText)
                  }
                }
              : method === 'files.readDocPreview' || method === 'files.readTerminalArtifactPreview'
                ? { content: '# Notes', isBinary: false }
                : {}
      return { id: 'r', ok: true, result, _meta: { runtimeId: 'wsl-runtime' } }
    }
  })
}))
vi.mock('../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: async (_path: string, id: string) => {
    if (id !== 'windows') {
      throw new Error(`Unknown environment: ${id}`)
    }
    return { id, name: 'Windows', pairingRevision: 3, runtimeId: 'windows-runtime' }
  }
}))
vi.mock('../../shared/remote-runtime/host-catalog/runtime-environments', async (actual) => ({
  ...(await actual<object>()),
  getPreferredPairedRuntimeConnection: () => ({ endpoint: 'ws://windows' })
}))

type PreviewSender = Parameters<typeof grantRemoteFilePreview>[0]['sender']
const { grantRemoteFilePreview } = await import('./media-preview-protocol')
const { mintDocPreviewGrant } =
  await import('../browser/document-preview/doc-preview-grant-registry')
const { readDocPreviewFile } = await import('../browser/document-preview/doc-preview-file-reader')

const environmentId = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: 'windows',
  hostEnvironmentId: 'wsl:Ubuntu'
})

function workspaceGrant(browserPageId: string) {
  return {
    owner: {
      kind: 'runtime' as const,
      environmentId,
      worktreeSelector: 'id:wt',
      worktreeRoot: '/home/me/repo'
    },
    root: '/home/me/repo/docs',
    entryRelativePath: 'notes.md',
    browserPageId
  }
}

function terminalGrant(browserPageId: string) {
  const workspace = workspaceGrant(browserPageId)
  return {
    ...workspace,
    owner: { ...workspace.owner, fileAccess: 'terminal-artifact' as const },
    root: '/home/me/.orca/attachments'
  }
}

beforeEach(() => {
  sent.length = 0
  tooLarge.value = false
  listedIdle.value = false
  snapshots.set('windows', {
    verification: 'verified',
    status: { capabilities: [RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY] }
  })
})

describe('a file on a relayed WSL host’s worktree', () => {
  it('opens as a media preview streamed from the host through the machine’s relay', async () => {
    const url = await grantRemoteFilePreview(
      {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a grant reads only the sender's id and its lifetime events.
        sender: Object.assign(new EventEmitter(), { id: 7 }) as unknown as PreviewSender
      },
      { environmentId, worktree: 'id:wt', relativePath: 'demo.mp4' },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a remote grant only carries the store along.
      {} as never
    )
    expect(url?.mediaUrl).toMatch(/^orca-media:\/\/file\//)
    expect(sent.map(({ method }) => method)).toEqual(
      expect.arrayContaining(['files.stat', 'files.readChunk'])
    )
    for (const call of sent) {
      expect(call.envelope).toEqual({ executionHost: 'runtime:wsl%3AUbuntu' })
    }
  })

  it('previews as a document read from the host through the machine’s relay', async () => {
    const grant = mintDocPreviewGrant({ ...workspaceGrant('page-1'), wake: true })
    await expect(readDocPreviewFile(grant, 'notes.md')).resolves.toMatchObject({ ok: true })
    expect(sent).toEqual([
      expect.objectContaining({
        method: 'files.readDocPreview',
        envelope: { executionHost: 'runtime:wsl%3AUbuntu', personAsked: true }
      })
    ])
    // A preview a person clicked open may wake the host.
    expect(sent[0].send.idlePassive).not.toBe(true)
  })

  it('wakes for the open even while the machine lists the host idle', async () => {
    listedIdle.value = true
    const grant = mintDocPreviewGrant({ ...workspaceGrant('page-9'), wake: true })
    await readDocPreviewFile(grant, 'notes.md')
    expect(sent.map(({ send }) => send.idlePassive)).toEqual([false])
  })

  it('wakes only for the open: a later re-read of the page, as a timer or reload sends, does not', async () => {
    const grant = mintDocPreviewGrant({ ...workspaceGrant('page-8'), wake: true })
    await readDocPreviewFile(grant, 'notes.md')
    // Hours later the machine has stopped the host idle, not yet re-listed, and the page reloads.
    await readDocPreviewFile(grant, 'notes.md')
    expect(sent.map(({ method }) => method)).toEqual([
      'files.readDocPreview',
      'files.readDocPreview'
    ])
    expect(sent.map(({ send }) => send.idlePassive)).toEqual([false, true])
  })

  it('reads a preview restored at launch idle-passively, before the machine has listed the host', async () => {
    const grant = mintDocPreviewGrant(workspaceGrant('page-3'))
    await expect(readDocPreviewFile(grant, 'notes.md')).resolves.toMatchObject({ ok: true })
    expect(sent.map(({ method }) => method)).toEqual(['files.readDocPreview'])
    expect(sent[0].send.idlePassive).toBe(true)
  })

  it('reads a mounted preview’s media by range idle-passively too', async () => {
    const grant = mintDocPreviewGrant({
      ...workspaceGrant('page-4'),
      entryRelativePath: 'clip.mp4'
    })
    await readDocPreviewFile(grant, 'clip.mp4')
    expect(sent.map(({ method }) => method)).toEqual(['files.readDocPreviewChunk'])
    expect(sent[0].send.idlePassive).toBe(true)
  })

  it('pages a mounted preview too large for one reply idle-passively', async () => {
    tooLarge.value = true
    await readDocPreviewFile(mintDocPreviewGrant(workspaceGrant('page-5')), 'notes.md')
    expect(sent.map(({ method }) => method)).toEqual([
      'files.readDocPreview',
      'files.readDocPreviewChunk'
    ])
    for (const call of sent) {
      expect(call.send.idlePassive).toBe(true)
    }
  })

  it('pages a terminal-linked file of a mounted preview idle-passively', async () => {
    tooLarge.value = true
    const grant = mintDocPreviewGrant({ ...terminalGrant('page-7'), entryRelativePath: 'notes.md' })
    await readDocPreviewFile(grant, 'notes.md')
    expect(sent.map(({ method }) => method)).toEqual(
      expect.arrayContaining(['files.statTerminalArtifact', 'files.readTerminalArtifactChunk'])
    )
    for (const call of sent) {
      expect(call.send.idlePassive).toBe(true)
    }
  })

  it('reads a terminal-linked media file of a mounted preview idle-passively', async () => {
    const grant = mintDocPreviewGrant({ ...terminalGrant('page-6'), entryRelativePath: 'clip.mp4' })
    const outcome = await readDocPreviewFile(grant, 'clip.mp4')
    if (outcome.ok && 'media' in outcome) {
      await outcome.media.read(0, 4)
      outcome.media.close()
    }
    expect(sent.map(({ method }) => method)).toEqual(
      expect.arrayContaining([
        'files.resolveTerminalPath',
        'files.statTerminalArtifact',
        'files.readTerminalArtifactChunk'
      ])
    )
    for (const call of sent) {
      expect(call.send.idlePassive).toBe(true)
    }
  })

  it('previews a file a terminal linked, through the machine’s relay', async () => {
    const grant = mintDocPreviewGrant({
      owner: {
        kind: 'runtime',
        environmentId,
        worktreeSelector: 'id:wt',
        worktreeRoot: '/home/me/repo',
        fileAccess: 'terminal-artifact'
      },
      root: '/home/me/.orca/attachments',
      entryRelativePath: 'notes.md',
      browserPageId: 'page-2'
    })
    await expect(readDocPreviewFile(grant, 'notes.md')).resolves.toMatchObject({ ok: true })
    expect(sent.map(({ method }) => method)).toEqual(
      expect.arrayContaining(['files.resolveTerminalPath', 'files.readTerminalArtifactPreview'])
    )
    for (const call of sent) {
      expect(call.envelope).toEqual({ executionHost: 'runtime:wsl%3AUbuntu' })
      // Minted without a gesture: neither the resolve nor the read may wake the host.
      expect(call.send.idlePassive).toBe(true)
    }
  })
})
