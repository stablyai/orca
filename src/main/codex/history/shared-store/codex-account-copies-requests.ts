import { listCodexAccountCopies } from './codex-account-copies'
import { compareTrashedCopies, finishTrashedCopies } from './codex-account-copies-delete'
import { foldKeptCopies } from './codex-account-copies-kept'
import { moveCopiesToTrash } from './codex-account-copies-trash'
import { removeEmptiedCopyFolders } from './codex-account-copy-roots'
import { holdThreadLockFolders } from './codex-thread-writer-locks'
import {
  checkVolume,
  recordProbeChildren,
  worstVolume
} from '../../../filesystem/local-volume-check'
import type {
  CodexAccountCopiesRequest,
  CodexAccountCopiesResponse
} from './codex-account-copies-worker-protocol'

export async function runCodexAccountCopiesRequest(
  request: CodexAccountCopiesRequest,
  holdLocks: typeof holdThreadLockFolders = holdThreadLockFolders,
  volume: typeof checkVolume = checkVolume
): Promise<CodexAccountCopiesResponse> {
  switch (request.op) {
    case 'volume': {
      recordProbeChildren(request.probes)
      try {
        const verdicts = await Promise.all(request.paths.map((path) => volume(path)))
        return { ok: true, op: 'volume', verdict: worstVolume(verdicts) }
      } finally {
        recordProbeChildren(null)
      }
    }
    case 'list':
      return { ok: true, op: 'list', ...listCodexAccountCopies(request) }
    case 'trash':
      return {
        ok: true,
        op: 'trash',
        ...(await moveCopiesToTrash(
          request.accountHome,
          request.copies,
          request.lockFolders,
          request.holdMs,
          holdLocks,
          (pid) => Atomics.store(request.helperPid, 0, pid)
        ))
      }
    case 'compare':
      return {
        ok: true,
        op: 'compare',
        ...compareTrashedCopies(
          request.accountHome,
          request.storeHome,
          request.copies,
          request.deadline
        )
      }
    case 'finish':
      return {
        ok: true,
        op: 'finish',
        tally: finishTrashedCopies(
          request.accountHome,
          request.remove,
          request.back,
          request.backAs
        )
      }
    case 'prune':
      foldKeptCopies(request.accountHome)
      removeEmptiedCopyFolders(request.accountHome, request.folders)
      return { ok: true, op: 'prune' }
  }
}
