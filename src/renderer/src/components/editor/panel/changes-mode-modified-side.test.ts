import { expect, it } from 'vitest'
import { getChangesModeModifiedSide } from './changes-mode-modified-side'

it("never makes a symlink's target text editable from the diff of the link", () => {
  expect(
    getChangesModeModifiedSide({
      diff: {
        kind: 'text',
        originalContent: 'guide.txt',
        modifiedContent: 'guide.txt',
        originalIsBinary: false,
        modifiedIsBinary: false,
        modifiedIsSymlink: true
      },
      lastKnownDiskSignature: undefined,
      workingTreeContent: 'First rule\nSecond rule\n',
      hasEditBuffer: true
    })
  ).toEqual({ content: 'guide.txt', editable: false })
})
