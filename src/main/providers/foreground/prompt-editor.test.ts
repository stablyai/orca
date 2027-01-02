import { afterEach, expect, it, vi } from 'vitest'
import { isAgentEditorInFront, namesPromptFile, isPromptEditorOpen } from './prompt-editor'
import { stubProcessRows } from './process-rows.test-support'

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

// A miss types agent mail into the person's CLAUDE.md; a false positive holds all mail to that terminal.
it("sees any file's editor below the agent in front, not its MCP servers or an editor it runs in", async () => {
  const inFront = { pgid: 200, tpgid: 200, stat: 'Sl+' }
  const claude = { pid: 200, ppid: 100, ...inFront, command: 'claude --resume x' }
  const below = (pid: number, command: string) => ({ pid, ppid: 200, ...inFront, command })
  const servers = [below(300, 'node /repo/mcp-server.mjs'), below(301, 'micro mcp serve')]

  stubProcessRows([claude, ...servers])
  expect(await isAgentEditorInFront('pts/3', 200)).toBe(false)

  const memory = below(400, '/usr/bin/vim.basic /home/u/.claude/CLAUDE.md')
  stubProcessRows([claude, ...servers, memory])
  expect(await isAgentEditorInFront('pts/3', 200)).toBe(true)

  // Claude in a terminal inside nvim: only nvim is on this one.
  stubProcessRows([{ ...claude, command: 'nvim /repo/notes.md' }])
  expect(await isAgentEditorInFront('pts/3', 200)).toBe(false)
})
