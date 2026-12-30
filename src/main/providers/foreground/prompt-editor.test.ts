import { expect, it } from 'vitest'
import { isPromptEditorCommand } from './prompt-editor'

const UUID = 'b13d535c-ee18-49fd-a965-55c41519b6b2'

// A miss here lets an account switch stop the editor and discard an unsaved prompt;
// a false positive keeps a terminal stuck on an exhausted account.
const promptEditorCommands = [
  `nvim -u NONE -n /tmp/claude-host-1000/claude-prompt-${UUID}.md`,
  '/bin/bash /x/myeditor /home/u/.codex/editor/.tmprZHXRB.md',
  'vim +12 /tmp/agy-prompt-123456.txt',
  'hx /tmp/agy-prompt-123456.txt:3',
  `C:\\WINDOWS\\system32\\cmd.exe /d /s /c ""C:\\VS Code\\bin\\code.cmd" --wait "C:\\Users\\a b\\AppData\\Local\\Temp\\claude-prompt-${UUID}.md""`,
  'notepad.exe C:\\Users\\a\\orca\\codex-accounts\\1\\home\\editor\\.tmpAb12Zz.md',
  `node /usr/lib/code/cli.js --wait /tmp/claude-prompt-${UUID}.md`,
  `emacsclient -t /tmp/claude-prompt-${UUID}.md`
]

const nonEditorCommands = [
  'claude',
  'codex resume 01a2',
  '/usr/bin/python3 -I W/mcp.py',
  'node /x/typescript-language-server --stdio',
  'gopls',
  `/bin/zsh -c -l eval 'cat /tmp/claude-prompt-${UUID}.md && ls'`,
  'vim /repo/src/editor/tmp.md',
  'vim /repo/docs/system-prompt-2.txt.bak',
  `claude /tmp/claude-prompt-${UUID}.md`,
  'bash -c sleep 3',
  'caffeinate -i -t 300',
  'npm exec @modelcontextprotocol/server-filesystem /repo',
  'docker run -i mcp/x',
  'git status --short',
  'C:\\Program Files\\nodejs\\node.exe C:\\x\\mcp\\index.js'
]

it.each(promptEditorCommands)('recognizes prompt editor %s', (command) => {
  expect(isPromptEditorCommand(command)).toBe(true)
})

it.each(nonEditorCommands)('ignores non-editor process %s', (command) => {
  expect(isPromptEditorCommand(command)).toBe(false)
})
