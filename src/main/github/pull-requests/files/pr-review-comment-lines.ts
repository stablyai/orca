import { patchCoordinates } from '@mattbusel/throng-review/coordinates'

export function getPRReviewCommentLineNumbersFromPatch(patch: string | undefined): number[] {
  const lineNumbers: number[] = []
  for (const row of patchCoordinates(patch ?? '')) {
    if (row.newLine !== null) {
      lineNumbers.push(row.newLine)
    }
  }
  return lineNumbers
}
