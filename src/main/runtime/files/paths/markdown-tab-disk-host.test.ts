import { expect, it } from 'vitest'
import { FILE_MUTATION_OWNERSHIP_RUNTIME_CAPABILITY } from '../../../../shared/file-access/files-runtime-capabilities'
import {
  FILE_WRITE_DISK_PRECONDITION_RUNTIME_CAPABILITY,
  FILE_WRITE_IDENTICAL_RUNTIME_CAPABILITY
} from '../../../../shared/file-write/file-write-disk-precondition'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { ResolvedRuntimeFileWorktree } from '../file-target'
import {
  readMarkdownTabFromDisk,
  saveMarkdownTabToDisk,
  type ListedMarkdownTab
} from './markdown-tab-disk-documents'
import { createMarkdownTabDiskHost } from './markdown-tab-disk-host'

const OWNERSHIP = FILE_MUTATION_OWNERSHIP_RUNTIME_CAPABILITY
const V1 = FILE_WRITE_DISK_PRECONDITION_RUNTIME_CAPABILITY
const EDITED = 'Caf\uFFFD au lait!\n'

const lossless = {
  expectedSignature: expect.any(String),
  expectedSignatureKind: 'decoded-text',
  requireLosslessUtf8: true
}

// Why: like the desktop editor, hosts that can't check bytes fall back to the decoded text and refuse any U+FFFD.
it.each([
  { host: 'pre-v1', capabilities: [OWNERSHIP], writes: [] },
  { host: 'v1', capabilities: [OWNERSHIP, V1], writes: [] },
  {
    host: 'identical-noop',
    capabilities: [OWNERSHIP, V1, FILE_WRITE_IDENTICAL_RUNTIME_CAPABILITY],
    writes: [
      {
        method: 'files.writeIfUnchanged',
        params: expect.objectContaining({ diskPrecondition: lossless })
      }
    ]
  }
])(
  'refuses a save that may rewrite non-UTF-8 bytes ($host)',
  async ({ capabilities, writes: expected }) => {
    const writes: { method: string; params: unknown }[] = []
    const host = createMarkdownTabDiskHost({
      requireStore: () => {
        throw new Error('local disk is not used')
      },
      getWorkspaceSessionForWorktree: () => ({
        activeRepoId: null,
        activeWorktreeId: null,
        activeTabId: null,
        tabsByWorktree: {},
        terminalLayoutsByTabId: {},
        openFilesByWorktree: {
          wt: [
            {
              filePath: '/r/notes.md',
              relativePath: 'notes.md',
              language: 'markdown',
              worktreeId: 'wt'
            }
          ]
        }
      }),
      resolveRuntimeFileTarget: async () => ({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtime routes use only the host id.
        worktree: { id: 'wt' } as ResolvedRuntimeFileWorktree,
        executionHostId: toRuntimeExecutionHostId('env')
      }),
      callEnvironment: async (_environmentId, method, params) => {
        if (method === 'status.get') {
          return { capabilities }
        }
        if (method === 'files.read') {
          return { content: 'Caf\uFFFD au lait.\n' }
        }
        writes.push({ method, params })
        return { ok: false, diskConflict: 'not-utf8' }
      },
      environmentPairingRevision: () => 1
    })
    const tab: ListedMarkdownTab = {
      id: 'tab',
      mode: 'edit',
      filePath: '/r/notes.md',
      sourceFilePath: '/r/notes.md',
      sourceRelativePath: 'notes.md',
      isDirty: false
    }
    const read = await readMarkdownTabFromDisk(host, 'wt', tab)

    await expect(saveMarkdownTabToDisk(host, 'wt', tab, read.version, EDITED)).rejects.toThrow(
      'not_utf8'
    )
    expect(writes).toEqual(expected)
  }
)
