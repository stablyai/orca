// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest'
import { splitSearchGlobPatterns } from '../../../../../../shared/file-search/text-search-glob-patterns'
import {
  folderRelativePathToIncludeGlob,
  selectedExplorerFolderIncludeGlob
} from './file-search-include-pattern'

describe('folderRelativePathToIncludeGlob', () => {
  it.each([
    ['logs\\daily', '/workspace', 'logs\\\\daily/**'],
    ['\\logs', '/workspace', '\\\\logs/**'],
    ['logs\\daily', 'C:\\repo', 'logs/daily/**'],
    [' reports', '/workspace', '\\ reports/**'],
    ['\u00a0reports', '/workspace', '\\\u00a0reports/**']
  ])('encodes the folder path %j under %j', (path, root, expected) => {
    expect(folderRelativePathToIncludeGlob(path, root)).toBe(expected)
    expect(splitSearchGlobPatterns(expected, 'rg')).toEqual([expected])
  })
})

describe('selectedExplorerFolderIncludeGlob', () => {
  function shellWith(children: string): HTMLElement {
    const shell = document.createElement('div')
    shell.setAttribute('data-orca-explorer-shell', '')
    shell.setAttribute('data-selected-folder-include-glob', 'src/components/**')
    shell.innerHTML = children
    return shell
  }

  it('scopes to the selected folder from focus inside the Explorer', () => {
    const shell = shellWith('<button></button>')
    expect(selectedExplorerFolderIncludeGlob(shell.querySelector('button'))).toBe(
      'src/components/**'
    )
  })

  it('ignores the hidden tree selection while the Host overlay is shown', () => {
    const shell = shellWith(
      '<button></button><div data-file-explorer-host-overlay=""><input /></div>'
    )
    expect(selectedExplorerFolderIncludeGlob(shell.querySelector('input'))).toBeNull()
    expect(selectedExplorerFolderIncludeGlob(shell.querySelector('button'))).toBeNull()
  })
})
