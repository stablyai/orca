import { describe, expect, it } from 'vitest'
import { resolveBotManagedFolderForReveal } from './use-bot-explorer-folder-scope'

describe('resolveBotManagedFolderForReveal', () => {
  it('keeps the selected nested managed folder when both outer and inner folders contain the revealed file', () => {
    const folders = ['/workspace/outer', '/workspace/outer/inner']

    expect(
      resolveBotManagedFolderForReveal(
        '/workspace/outer/inner',
        folders,
        '/workspace/outer/inner/notes.md'
      )
    ).toBe('/workspace/outer/inner')
  })

  it('falls back to the first containing managed folder when the selected folder does not contain the file', () => {
    const folders = ['/workspace/outer', '/workspace/other']

    expect(
      resolveBotManagedFolderForReveal('/workspace/other', folders, '/workspace/outer/readme.md')
    ).toBe('/workspace/outer')
    expect(resolveBotManagedFolderForReveal('/workspace/other', folders, '/outside/file.md')).toBe(
      null
    )
  })
})
