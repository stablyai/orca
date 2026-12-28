import { expect, it } from 'vitest'
import { botFolderBranch, settledFolderClicks } from './bot-folder-clicks'

// #78696: reconciling a batch used to visit every ancestor of every folder for each result.
it('indexes a deep layout once and encodes each overlapping subtree member once', () => {
  let reads = 0
  const folders = Array.from({ length: 256 }, (_, n) => {
    const keys = n < 255 ? [`folder:${n + 1}`] : ['local/crew']
    return {
      id: String(n),
      name: String(n),
      icon: 'Layers',
      folded: false,
      get keys() {
        reads++
        return keys
      }
    }
  })
  const ids = folders.slice(0, 32).map(({ id }) => id)
  const branches = ids.map((id): [string, string] => [id, botFolderBranch(folders, id)])
  const settled = ids.map((id): [string, boolean] => [id, true])
  reads = 0
  expect([...settledFolderClicks(folders, { branches, settled })]).toEqual(settled)
  expect(reads).toBe(512)
})
