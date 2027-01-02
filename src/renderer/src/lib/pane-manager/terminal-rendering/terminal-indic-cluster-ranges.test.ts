import { describe, expect, it } from 'vitest'

import { findIndicClusterRanges } from './terminal-indic-cluster-ranges'

describe('findIndicClusterRanges', () => {
  it('joins a Thai or Lao SARA AM cell to the letter cell before it, with marks on either side', () => {
    expect(findIndicClusterRanges('ทำงาน กำลัง')).toEqual([
      [0, 2],
      [6, 8]
    ])
    expect(findIndicClusterRanges('น้ำ นำ้')).toEqual([
      [0, 3],
      [4, 7]
    ])
    expect(findIndicClusterRanges('ທຳ ນ້ຳ ກຳລັງ')).toEqual([
      [0, 2],
      [3, 6],
      [7, 9]
    ])
  })

  it('joins only letter-based SARA AM clusters on a mixed row', () => {
    // Decomposed NIGGAHITA + AA already renders per-cell; a bare or cross-script SARA AM, or a Thai letter + Devanagari spacing mark, does not join.
    expect(findIndicClusterRanges('ls ทำ ທໍາ aำ ำ ক্ষ কำ ນ້ຳ \u0E01\u093E')).toEqual([
      [3, 5],
      [15, 18],
      [22, 25]
    ])
  })
})
