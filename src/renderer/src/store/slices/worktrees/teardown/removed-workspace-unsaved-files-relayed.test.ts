// A host retirement flushes the pending edits of files its removed hosts own. A file on a removed
// machine's relayed WSL host, reached over SSH, matched neither by its owner id nor its host.
import { describe, expect, it, vi } from 'vitest'
import type { OpenFile } from '../../editor/types/open-file'
import { createTestStore } from '../../../testing/app-store-test-fixture'

const flushRemovalPendingEdits = vi.hoisted(() => vi.fn())
vi.mock('@/components/editor/save/flush/removal-unsaved-editor-files', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  flushRemovalPendingEdits
}))

import { flushRetiredHostEdits } from './removed-workspace-unsaved-files'

function openFile(id: string, runtimeEnvironmentId: string): OpenFile {
  return {
    id,
    filePath: `/repo/${id}.md`,
    relativePath: `${id}.md`,
    worktreeId: 'repo-r::/work/a',
    language: 'markdown',
    isDirty: true,
    mode: 'edit',
    runtimeEnvironmentId,
    // Reached over SSH, so its host is the SSH target, not the runtime.
    externalSshTargetId: 'box-1'
  }
}

describe('flushRetiredHostEdits', () => {
  it("flushes a file owned by a removed machine's relayed WSL host", () => {
    const state = {
      ...createTestStore().getState(),
      openFiles: [
        openFile('on-relayed', 'relayed-wsl:desk-pc:wsl%3AUbuntu'),
        openFile('on-survivor', 'env-host-b')
      ]
    }
    flushRetiredHostEdits(state, new Set(['desk-pc']))
    expect(flushRemovalPendingEdits).toHaveBeenCalledWith(state, ['on-relayed'])
  })
})
