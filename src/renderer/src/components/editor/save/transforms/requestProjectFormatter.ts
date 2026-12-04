import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  getRelativePathInsideWorktree,
  withSshMutationExpectation
} from '@/runtime/files/runtime-file-routing'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { assertRemoteWriteFitsOneRequest } from '@/runtime/files/mutations/runtime-file-mutation-client'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import type { EditorFormatResult } from '../../../../../../shared/editor/formatting/editor-formatter'

export async function requestProjectFormatter(
  context: RuntimeFileOperationArgs,
  filePath: string,
  text: string,
  assertCurrent: () => void
): Promise<EditorFormatResult> {
  const { worktreeId, worktreePath, target, expectedEnvironmentPairingRevision } = context
  const relativePath = getRelativePathInsideWorktree(worktreePath, filePath)
  if (!worktreeId || relativePath === null) {
    return { kind: 'skipped' }
  }
  if (target.kind === 'environment') {
    assertRemoteWriteFitsOneRequest(text)
  }
  const result = await callRuntimeRpc<EditorFormatResult>(
    target,
    'files.formatText',
    withSshMutationExpectation(context, {
      worktree: toRuntimeWorktreeSelector(worktreeId),
      relativePath,
      content: text
    }),
    { timeoutMs: 15_000, expectedEnvironmentPairingRevision, beforeSend: assertCurrent }
  )
  assertCurrent()
  return result
}
