import { hasUtf16ByteOrderMark } from '../../../../shared/text/byte-order-mark'
import type { GitDiffTextResult } from '../../../../shared/git/diff/git-diff-compare-types'
import { diskSignatureOfUtf8 } from '../../../filesystem/local-file-io/utf8-disk-signature'

export type ModifiedDiskBaseline = Pick<
  GitDiffTextResult,
  'modifiedUtf8DiskSignature' | 'modifiedHasUtf16Bom'
>

export async function readModifiedDiskBaseline(bytes: Buffer): Promise<ModifiedDiskBaseline> {
  const baseline: ModifiedDiskBaseline = {
    modifiedUtf8DiskSignature: await diskSignatureOfUtf8(bytes)
  }
  if (hasUtf16ByteOrderMark(bytes)) {
    baseline.modifiedHasUtf16Bom = true
  }
  return baseline
}
