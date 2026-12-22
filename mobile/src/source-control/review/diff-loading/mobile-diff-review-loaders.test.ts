import { describe, expect, it } from 'vitest'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import { resolveMobileFileTabDoc } from '../../../files/session-documents/mobile-file-tab-doc'
import { createFakeRpcClient } from '../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { loadMobileDiffReviewDiff, type MobileReviewDiffInput } from './mobile-diff-review-loaders'

const envelope = { id: '1', _meta: { runtimeId: 'r' } }
const refused: RpcResponse = {
  ...envelope,
  ok: false,
  error: { code: 'internal_error', message: 'unreadable' }
}

function clientAnswering(reply: RpcResponse) {
  const client = createFakeRpcClient()
  return { ...client, sendRequest: async () => reply }
}

const deletedRow = (scope: MobileReviewDiffInput['scope']): MobileReviewDiffInput => ({
  itemKey: 'item',
  scope,
  filePath: 'gone.txt',
  oldPath: null,
  deleted: true,
  statusRevision: null,
  baseRef: 'main',
  baseOid: null,
  headOid: 'b'.repeat(40),
  mergeBase: 'a'.repeat(40),
  commitOid: 'b'.repeat(40),
  parentOid: 'a'.repeat(40),
  ignoreTrimWhitespace: false
})

describe('loadMobileDiffReviewDiff on a deleted row whose read was refused', () => {
  const client = clientAnswering(refused)

  it.each(['commit', 'branch'] as const)('reports the failure for a %s diff', async (scope) => {
    await expect(loadMobileDiffReviewDiff(client, 'wt', deletedRow(scope))).rejects.toThrow()
  })

  it.each(['unstaged', 'staged'] as const)('still shows %s as deleted', async (scope) => {
    expect(await loadMobileDiffReviewDiff(client, 'wt', deletedRow(scope))).toEqual({
      kind: 'deleted',
      itemKey: 'item'
    })
  })
})

it('reports a diff the host blanked for its size as too large, never as unchanged', async () => {
  const client = clientAnswering({
    ...envelope,
    ok: true,
    result: {
      kind: 'text',
      originalContent: '',
      modifiedContent: '',
      originalIsBinary: false,
      modifiedIsBinary: false,
      largeDiffRenderLimit: {
        limited: true,
        reason: 'line-count',
        lineCounts: { original: 120_001, modified: 120_001 },
        lineCountsAreMinimum: { original: true, modified: true },
        characterCount: 3_129_179,
        limits: { maxLinesPerSide: 120_000, maxCombinedCharacters: 6_000_000 }
      }
    }
  })

  expect(
    await loadMobileDiffReviewDiff(client, 'wt', { ...deletedRow('unstaged'), deleted: false })
  ).toEqual({ kind: 'too-large', itemKey: 'item' })
  await expect(
    resolveMobileFileTabDoc(client, {
      worktreeId: 'wt',
      relativePath: 'rows.csv',
      diffSource: 'unstaged'
    })
  ).rejects.toThrow('file_too_large')
})
