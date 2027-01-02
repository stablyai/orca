import { afterEach, expect, it, vi } from 'vitest'
import * as processTableSnapshotReader from '#shared/process-observation/tables/process-table-snapshot-reader'
import * as windowsProcessTable from '../../windows/windows-process-table'
import { namesPromptFile, isPromptEditorOpen } from './prompt-editor'

afterEach(() => {
  vi.restoreAllMocks()
})

const UUID = 'b13d535c-ee18-49fd-a965-55c41519b6b2'

// A miss here lets an account switch stop the editor and discard an unsaved prompt;
// a false positive keeps a terminal stuck on an exhausted account.
const promptEditorCommands = [
  `nvim -u NONE -n /tmp/claude-host-1000/claude-prompt-${UUID}.md`,
  `vim /tmp/claude-prompt-${UUID}.md -c startinsert`,
  '/bin/bash /x/myeditor /home/u/.codex/editor/.tmprZHXRB.md',
  'vim +12 /tmp/antigravity-prompt-123456.txt',
  'hx /tmp/antigravity-prompt-123456.txt:3',
  'vim /home/u/scratch/antigravity-prompt-1234567890.txt',
  'notepad.exe "C:\\Users\\a b\\Temp\\antigravity-prompt-123456789.txt"',
  `C:\\WINDOWS\\system32\\cmd.exe /d /s /c ""C:\\VS Code\\bin\\code.cmd" --wait "C:\\Users\\a b\\AppData\\Local\\Temp\\claude-prompt-${UUID}.md""`,
  `C:\\WINDOWS\\system32\\cmd.exe /d /s /c ""C:\\Program Files\\vim.exe" "C:\\Users\\a b\\Temp\\claude-prompt-${UUID}.md" -c startinsert"`,
  'notepad.exe C:\\Users\\a\\orca\\codex-accounts\\1\\home\\editor\\.tmpAb12Zz.md',
  '/bin/sh /x/ed /Users/u/Library/Application Support/orca/codex-accounts/1/home/editor/.tmprZHXRB.md',
  `node /usr/lib/code/cli.js --wait /tmp/claude-prompt-${UUID}.md`,
  `emacsclient -t /tmp/claude-prompt-${UUID}.md`
]

const nonEditorCommands = [
  '/usr/bin/python3 -I W/mcp.py',
  'node /x/typescript-language-server --stdio',
  'gopls',
  `/bin/zsh -c -l eval 'cat /tmp/claude-prompt-${UUID}.md && ls'`,
  'vim /repo/src/editor/tmp.md',
  'vim /repo/docs/system-prompt-2.txt.bak',
  'tail -f /repo/system-prompt-12345.txt',
  'tail -f C:\\repo\\Temp\\x-prompt-12345.txt',
  'bash -c sleep 3',
  'caffeinate -i -t 300',
  'npm exec @modelcontextprotocol/server-filesystem /repo',
  'docker run -i mcp/x',
  'git status --short',
  'C:\\Program Files\\nodejs\\node.exe C:\\x\\mcp\\index.js'
]

it.each(promptEditorCommands)('recognizes prompt editor %s', (command) => {
  expect(namesPromptFile(command)).toBe(true)
})

it.each(nonEditorCommands)('ignores non-editor process %s', (command) => {
  expect(namesPromptFile(command)).toBe(false)
})

function stubProcessRows(rows: { pid: number; ppid: number; stat: string; command: string }[]) {
  vi.spyOn(windowsProcessTable, 'readWindowsProcessTableFresh').mockResolvedValue(
    rows.map((row) => ({ ...row, name: '' }))
  )
  vi.spyOn(processTableSnapshotReader, 'getFreshShellForegroundSnapshot').mockResolvedValue(rows)
}

it('counts only living descendants of a recognized agent waiting on a prompt file', async () => {
  const claudeFile = `/tmp/claude-prompt-${UUID}.md`
  stubProcessRows([
    { pid: 100, ppid: 1, stat: 'S', command: 'zsh' },
    { pid: 200, ppid: 100, stat: 'S+', command: 'claude' },
    { pid: 300, ppid: 200, stat: 'S+', command: `vim ${claudeFile} -c startinsert` }
  ])
  expect(await isPromptEditorOpen(100)).toBe(true)

  // Sibling processes beside the agent (tail, vim, watcher) and an agent's own tools must not count.
  for (const bad of [
    { pid: 300, ppid: 100, stat: 'S', command: 'tail -f /repo/system-prompt-2026.txt' },
    { pid: 300, ppid: 100, stat: 'S', command: `vim ${claudeFile}` },
    { pid: 300, ppid: 200, stat: 'S', command: 'tail -f /repo/system-prompt-2026.txt' },
    ...(process.platform === 'win32'
      ? []
      : [{ pid: 300, ppid: 200, stat: 'Z+', command: `vim ${claudeFile}` }])
  ]) {
    stubProcessRows([
      { pid: 100, ppid: 1, stat: 'S', command: 'zsh' },
      { pid: 200, ppid: 100, stat: 'S+', command: 'claude' },
      bad
    ])
    expect(await isPromptEditorOpen(100)).toBe(false)
  }
})

it('sees the editor of an agent that replaced the terminal shell', async () => {
  stubProcessRows([
    { pid: 100, ppid: 1, stat: 'S+', command: 'claude' },
    { pid: 300, ppid: 100, stat: 'S+', command: `vim /tmp/claude-prompt-${UUID}.md` }
  ])
  expect(await isPromptEditorOpen(100)).toBe(true)
})

it.each([
  '/home/u/.local/share/claude/versions/2.1.358',
  '/Users/u/.local/share/claude/versions/2.1.358 --resume x',
  '"C:\\Users\\a b\\.local\\bin\\claude.exe" --resume x'
])('sees the editor of a native Claude install running as %s', async (command) => {
  stubProcessRows([
    { pid: 100, ppid: 1, stat: 'S', command: 'zsh' },
    { pid: 200, ppid: 100, stat: 'S+', command },
    { pid: 300, ppid: 200, stat: 'S+', command: `vim /tmp/claude-prompt-${UUID}.md` }
  ])
  expect(await isPromptEditorOpen(100)).toBe(true)
})
