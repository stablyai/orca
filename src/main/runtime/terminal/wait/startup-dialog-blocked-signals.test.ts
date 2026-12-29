import { describe, expect, it } from 'vitest'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { parseApprovalFromStatus } from '#shared/native-chat/input/native-chat-interactive-prompt'
import { startupDialogPrompt } from '../output/startup-dialog-screen'
import { showsClaudeDialog } from './claude-open-dialog-hold'
import { showsOpenClaudeMenu } from './claude-open-menu'
import { detectTerminalWaitBlockedReason } from './terminal-wait-detection'

// Real Claude Code 2.1.358 screens captured in isolated homes with synthetic paths.
const RULE_120 = '─'.repeat(120)
const RULE_50 = '─'.repeat(50)
const RULE_34 = '─'.repeat(34)

const MCP_SINGLE_120 = [
  RULE_120,
  '  New MCP server found in this project: scratch-echo',
  '',
  '  MCP servers may execute code or access system resources. All tool calls require approval. Learn more in the MCP',
  '  documentation.',
  '',
  '    Use this MCP server',
  '    Use this and all future MCP servers in this project',
  '  ❯ Continue without using this MCP server',
  '',
  '  enter to confirm · esc to reject'
]

const MCP_SINGLE_50 = [
  RULE_50,
  '  New MCP server found in this project:',
  '  scratch-echo',
  '',
  '  MCP servers may execute code or access system',
  '  resources. All tool calls require approval.',
  '  Learn more in the MCP documentation.',
  '',
  '    Use this MCP server',
  '    Use this and all future MCP servers in this',
  '    project',
  '  ❯ Continue without using this MCP server',
  '',
  '  enter to confirm · esc to reject'
]

const MCP_SINGLE_34 = [
  RULE_34,
  '  New MCP server found in this',
  '  project: scratch-echo',
  '',
  '  MCP servers may execute code',
  '  or access system resources.',
  '  All tool calls require',
  '  approval. Learn more in the',
  '  MCP documentation.',
  '',
  '    Use this MCP server',
  '    Use this and all future MCP',
  '    servers in this project',
  '  ❯ Continue without using this',
  '    MCP server',
  '',
  '  enter to confirm · esc to',
  '  reject'
]

const MCP_MULTI_120 = [
  RULE_120,
  '  2 new MCP servers found in this project',
  '  Select any you wish to enable.',
  '',
  '  MCP servers may execute code or access system resources. All tool calls require approval. Learn more in the MCP',
  '  documentation.',
  '',
  '  ❯ [✔] scratch-echo',
  '    [✔] scratch-time',
  '       Enable selected',
  '',
  '  space to select · esc to reject all'
]

const MCP_MULTI_34 = [
  RULE_34,
  '  2 new MCP servers found in',
  '  this project',
  '  Select any you wish to enable.',
  '',
  '  MCP servers may execute code',
  '  or access system resources.',
  '  All tool calls require',
  '  approval. Learn more in the',
  '  MCP documentation.',
  '',
  '  ❯ [✔] srv-1',
  '    [✔] srv-2',
  '       Enable selected',
  '',
  '  space to select · esc to',
  '  reject all'
]

const CUSTOM_API_KEY_120 = [
  RULE_120,
  '  Detected a custom API key in your environment',
  '',
  '  ANTHROPIC_API_KEY: sk-ant-...00000000000-000000AA',
  '',
  '  Do you want to use this API key?',
  '',
  '    Yes',
  '  ❯ No (recommended)',
  '',
  '  enter to confirm · esc to cancel'
]

const CUSTOM_API_KEY_34 = [
  RULE_34,
  '  Detected a custom API key in',
  '  your environment',
  '',
  '  ANTHROPIC_API_KEY:',
  '  sk-ant-...00000000000-000000AA',
  '',
  '  Do you want to use this API',
  '  key?',
  '',
  '    Yes',
  '  ❯ No (recommended)',
  '',
  '  enter to confirm · esc to',
  '  cancel'
]

const BYPASS_PERMISSIONS_50 = [
  RULE_50,
  '  WARNING: Claude Code running in Bypass',
  '  Permissions mode',
  '',
  '  In Bypass Permissions mode, Claude Code will',
  '  not ask for your approval before running',
  '  potentially dangerous commands.',
  '  This mode should only be used in a sandboxed',
  '  container/VM that has restricted internet',
  '  access and can easily be restored if damaged.',
  '',
  '  By proceeding, you accept all responsibility',
  '  for actions taken while running in Bypass',
  '  Permissions mode.',
  '',
  '  https://code.claude.com/docs/en/security',
  '',
  '  ❯ No, exit',
  '    Yes, I accept',
  '',
  '  enter to confirm · esc to cancel'
]

const EXTERNAL_IMPORTS_120 = [
  RULE_120,
  '  Allow external CLAUDE.md file imports?',
  '',
  "  This project's CLAUDE.md or .claude/rules imports files outside the current working directory. Never allow this for",
  '  third-party repositories.',
  '',
  '  External imports:',
  '    /workspace/outside/notes.md',
  '',
  '  Important: Only use Claude Code with files you trust. Accessing untrusted files may pose security risks',
  '  https://code.claude.com/docs/en/security',
  '',
  '  ❯ No, disable external imports',
  '    Yes, allow external imports',
  '',
  '  enter to confirm · esc to disable'
]

const EXTERNAL_IMPORTS_50 = [
  RULE_50,
  '  Allow external CLAUDE.md file imports?',
  '',
  "  This project's CLAUDE.md or .claude/rules",
  '  imports files outside the current working',
  '  directory. Never allow this for third-party',
  '  repositories.',
  '',
  '  External imports:',
  '    /workspace/outside/notes.md',
  '',
  '  Important: Only use Claude Code with files you',
  '  trust. Accessing untrusted files may pose',
  '  security risks',
  '  https://code.claude.com/docs/en/security',
  '',
  '  ❯ No, disable external imports',
  '    Yes, allow external imports',
  '',
  '  enter to confirm · esc to disable'
]

const EXTERNAL_IMPORTS_34 = [
  RULE_34,
  '  Allow external CLAUDE.md file',
  '  imports?',
  '',
  "  This project's CLAUDE.md or",
  '  .claude/rules imports files',
  '  outside the current working',
  '  directory. Never allow this',
  '  for third-party repositories.',
  '',
  '  External imports:',
  '    /workspace/…tside/notes.md',
  '',
  '  Important: Only use Claude',
  '  Code with files you trust.',
  '  Accessing untrusted files may',
  '  pose security risks https://co',
  '  de.claude.com/docs/en/security',
  '',
  '  ❯ No, disable external imports',
  '    Yes, allow external imports',
  '',
  '  enter to confirm · esc to',
  '  disable'
]

const FOLDER_TRUST_50 = [
  RULE_50,
  ' Trust this folder?',
  '',
  ' │ /workspace/project',
  '',
  ' Files here can run code without asking.',
  ' Learn more',
  '',
  ' ❯ No, exit',
  '   Yes, I trust this folder',
  '',
  ' enter to confirm · esc to cancel'
]

const CODE_MODE_120 = [
  RULE_120,
  '  Code Mode (experimental)',
  '',
  '  In Code Mode, Claude works by writing and running JavaScript that calls its tools, instead of calling them one at a',
  '  time.',
  '',
  '  ❯ No, start without it',
  '    Yes, turn on Code Mode',
  '',
  '  Tell us how it goes with /feedback',
  '',
  '  enter to confirm · esc to start without it'
]

const CODE_MODE_34 = [
  RULE_34,
  '  Code Mode (experimental)',
  '',
  '  In Code Mode, Claude works by',
  '  writing and running JavaScript',
  '  that calls its tools, instead',
  '  of calling them one at a time.',
  '',
  '  ❯ No, start without it',
  '    Yes, turn on Code Mode',
  '',
  '  Tell us how it goes with',
  '  /feedback',
  '',
  '  enter to confirm · esc to',
  '  start without it'
]

const ADD_DIR_TRUST_50 = [
  RULE_50,
  ' Adding a new directory:',
  '',
  ' /workspace/extra-folder',
  '',
  " This session hasn't worked here before. Is this",
  ' a directory you created or one you trust?',
  " Claude Code'll be able to read, edit, and",
  ' execute files here.',
  '',
  ' Learn more',
  '',
  ' ❯ No, start without it',
  '   Yes, add it',
  '',
  ' enter to confirm · esc to exit'
]

const CLAUDE_COMPOSER = [
  ' Claude Code v2.1.358',
  ' Opus 5.6 · Claude Max',
  ' /workspace/project',
  RULE_50,
  '❯ ',
  RULE_50,
  '  ⏵⏵ auto mode on (shift+tab to cycle)'
]

async function readCard(rows: readonly string[], cols = 120) {
  const emulator = new HeadlessEmulator({ cols, rows: Math.max(rows.length + 2, 35) })
  try {
    await emulator.write(rows.join('\r\n'))
    return startupDialogPrompt(emulator, 'claude')
  } finally {
    emulator.dispose()
  }
}

describe('Claude 2.1.358 startup menus', () => {
  it('detects every startup menu at normal and narrow widths in wait-blocked detection', () => {
    expect(detectTerminalWaitBlockedReason(MCP_SINGLE_120.join('\n'))).toBe(
      'agent-startup-menu-prompt'
    )
    expect(detectTerminalWaitBlockedReason(MCP_SINGLE_50.join('\n'))).toBe(
      'agent-startup-menu-prompt'
    )
    expect(detectTerminalWaitBlockedReason(MCP_SINGLE_34.join('\n'))).toBe(
      'agent-startup-menu-prompt'
    )
    expect(detectTerminalWaitBlockedReason(MCP_MULTI_120.join('\n'))).toBe(
      'agent-startup-menu-prompt'
    )
    expect(detectTerminalWaitBlockedReason(MCP_MULTI_34.join('\n'))).toBe(
      'agent-startup-menu-prompt'
    )
    expect(detectTerminalWaitBlockedReason(CUSTOM_API_KEY_120.join('\n'))).toBe(
      'agent-startup-menu-prompt'
    )
    expect(detectTerminalWaitBlockedReason(CUSTOM_API_KEY_34.join('\n'))).toBe(
      'agent-startup-menu-prompt'
    )
    expect(detectTerminalWaitBlockedReason(BYPASS_PERMISSIONS_50.join('\n'))).toBe(
      'agent-startup-menu-prompt'
    )
    expect(detectTerminalWaitBlockedReason(EXTERNAL_IMPORTS_120.join('\n'))).toBe(
      'agent-startup-menu-prompt'
    )
    expect(detectTerminalWaitBlockedReason(EXTERNAL_IMPORTS_50.join('\n'))).toBe(
      'agent-startup-menu-prompt'
    )
    expect(detectTerminalWaitBlockedReason(EXTERNAL_IMPORTS_34.join('\n'))).toBe(
      'agent-startup-menu-prompt'
    )
    expect(detectTerminalWaitBlockedReason(FOLDER_TRUST_50.join('\n'))).toBe(
      'agent-trust-workspace'
    )
    expect(detectTerminalWaitBlockedReason(CODE_MODE_120.join('\n'))).toBe(
      'agent-startup-menu-prompt'
    )
    expect(detectTerminalWaitBlockedReason(CODE_MODE_34.join('\n'))).toBe(
      'agent-startup-menu-prompt'
    )
    expect(detectTerminalWaitBlockedReason(ADD_DIR_TRUST_50.join('\n'))).toBe(
      'agent-startup-menu-prompt'
    )
  })

  it('builds startup chat cards for the new footers, Code Mode feedback line, and narrow wraps', async () => {
    const mcpSingle = await readCard(MCP_SINGLE_120)
    expect(mcpSingle?.aimed).toBe(true)
    expect(parseApprovalFromStatus(mcpSingle?.prompt)?.options).toEqual([
      { label: 'Use this MCP server', send: '\x1b[A\x1b[A\r' },
      { label: 'Use this and all future MCP servers in this project', send: '\x1b[A\r' },
      { label: 'Continue without using this MCP server', send: '\r' }
    ])

    const mcpNarrow = await readCard(MCP_SINGLE_50, 50)
    expect(mcpNarrow?.aimed).toBe(false)
    expect(parseApprovalFromStatus(mcpNarrow?.prompt)?.options).toEqual([])

    const mcpWrappedFooter = await readCard(MCP_SINGLE_34, 34)
    expect(mcpWrappedFooter?.aimed).toBe(false)
    expect(parseApprovalFromStatus(mcpWrappedFooter?.prompt)?.options).toEqual([])

    const externalImports = await readCard(EXTERNAL_IMPORTS_120)
    expect(externalImports?.aimed).toBe(true)
    expect(parseApprovalFromStatus(externalImports?.prompt)?.options).toEqual([
      { label: 'No, disable external imports', send: '\r' },
      { label: 'Yes, allow external imports', send: '\x1b[B\r' }
    ])

    const codeMode = await readCard(CODE_MODE_120)
    expect(codeMode?.aimed).toBe(true)
    expect(parseApprovalFromStatus(codeMode?.prompt)?.options).toEqual([
      { label: 'No, start without it', send: '\r' },
      { label: 'Yes, turn on Code Mode', send: '\x1b[B\r' }
    ])

    const addDir = await readCard(ADD_DIR_TRUST_50, 50)
    expect(addDir?.aimed).toBe(true)
    expect(parseApprovalFromStatus(addDir?.prompt)?.options).toEqual([
      { label: 'No, start without it', send: '\r' },
      { label: 'Yes, add it', send: '\x1b[B\r' }
    ])

    const multiWrapped = await readCard(MCP_MULTI_34, 34)
    expect(multiWrapped?.aimed).toBe(true)
    expect(parseApprovalFromStatus(multiWrapped?.prompt)?.options).toEqual([
      { label: 'Enable selected', send: '\x1b[B\x1b[B\r' },
      { label: 'Reject all', send: '\x1b' }
    ])
  })

  it('holds Claude open-menu and dialog checks on the new startup footers', () => {
    for (const screen of [
      MCP_SINGLE_120,
      MCP_SINGLE_34,
      MCP_MULTI_120,
      MCP_MULTI_34,
      EXTERNAL_IMPORTS_120,
      EXTERNAL_IMPORTS_34,
      CODE_MODE_120,
      CODE_MODE_34,
      ADD_DIR_TRUST_50
    ]) {
      expect(showsOpenClaudeMenu({ lines: screen })).toBe(true)
      expect(showsClaudeDialog(screen)).toBe(true)
    }
  })

  it('ignores replies that quote startup menus and answered menus left in scrollback', async () => {
    const quotedReply = [
      'When Claude starts with a new server, it shows "New MCP server found in this project"',
      'with "Use this MCP server" and "enter to confirm · esc to reject".',
      'For external imports it shows "Allow external CLAUDE.md file imports?" and',
      '"Yes, allow external imports" with "enter to confirm · esc to disable".',
      ...CLAUDE_COMPOSER
    ]
    expect(detectTerminalWaitBlockedReason(quotedReply.join('\n'))).toBeNull()
    expect(await readCard(quotedReply)).toBeNull()
    expect(showsOpenClaudeMenu({ lines: quotedReply })).toBe(false)

    // Quoting Code Mode's option above another picker's key row must not match Code Mode.
    expect(
      detectTerminalWaitBlockedReason(
        'Pick "Yes, turn on Code Mode".\nCode Mode (experimental) is on\nEnter to confirm · Esc to cancel'
      )
    ).toBeNull()

    // An answered menu remaining in scrollback above Claude's live composer must not block,
    // even when the menu's bottom options and key row still fall inside the 12-line tail window.
    const shortComposer = [RULE_50, '❯ ', RULE_50, '  ⏵⏵ auto mode on (shift+tab to cycle)']
    const answeredMcp = [...MCP_SINGLE_120, '', ...shortComposer]
    expect(detectTerminalWaitBlockedReason(answeredMcp.join('\n'))).toBeNull()
    expect(await readCard(answeredMcp)).toBeNull()
    expect(showsOpenClaudeMenu({ lines: answeredMcp })).toBe(false)

    const answeredCodeMode = [...CODE_MODE_120, '', ...shortComposer]
    expect(detectTerminalWaitBlockedReason(answeredCodeMode.join('\n'))).toBeNull()
    expect(await readCard(answeredCodeMode)).toBeNull()
  })
})
