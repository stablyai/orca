import type { Terminal } from '@xterm/xterm'
// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'

const mocks: { wslRuntimeDistro: string | null; worktreePath: string } = vi.hoisted(() => ({
  wslRuntimeDistro: null,
  worktreePath: ''
}))

vi.mock('@/runtime/files/imports/agent-file-staging', () => ({
  resolveAgentStagingWorktreePath: () => mocks.worktreePath
}))
vi.mock('@/runtime/hosts/preflight/local-preflight-context', () => ({
  getLocalProjectExecutionRuntimeContext: () =>
    mocks.wslRuntimeDistro
      ? { status: 'resolved', runtime: { kind: 'wsl', distro: mocks.wslRuntimeDistro } }
      : undefined
}))

import { createTerminalClipboardCopiedFiles } from './terminal-clipboard-copied-files'
import { pasteTerminalClipboard } from './terminal-clipboard-paste'

const SAVED = 'C:\\Users\\me\\AppData\\Local\\Temp\\orca-pasted.png'

describe('pasted clipboard image path', () => {
  it.each([
    [
      'a WSL UNC worktree',
      '\\\\wsl.localhost\\Ubuntu\\home\\me\\repo',
      null,
      '/mnt/c/Users/me/AppData/Local/Temp/orca-pasted.png'
    ],
    [
      'a drive-letter project that runs in WSL',
      'C:\\repo',
      'Ubuntu',
      '/mnt/c/Users/me/AppData/Local/Temp/orca-pasted.png'
    ],
    ['a native Windows project', 'C:\\repo', null, SAVED]
  ])(
    'is written in the pane shell spelling for %s',
    async (_name, worktreePath, distro, written) => {
      mocks.worktreePath = worktreePath
      mocks.wslRuntimeDistro = distro
      vi.stubGlobal('api', { ui: { clipboardHasImage: async () => true } })
      const pasteText = vi.fn(() => true)
      await pasteTerminalClipboard({
        terminal: {} as Terminal,
        readClipboardContent: async () => ({
          text: '',
          filePaths: [],
          linkHtml: '',
          hasImage: true
        }),
        copiedFiles: createTerminalClipboardCopiedFiles({
          managerRef: { current: null },
          paneTransportsRef: { current: new Map() },
          worktreeId: 'wt-1',
          tabId: 'tab-1',
          cwd: undefined,
          pane: { id: 1, leafId: 'leaf-1' }
        }),
        saveClipboardImageAsTempFile: async () => SAVED,
        pasteText
      })
      expect(pasteText).toHaveBeenCalledWith(written, expect.anything())
    }
  )
})
