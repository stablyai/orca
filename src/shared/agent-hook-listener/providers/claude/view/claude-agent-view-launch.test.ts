import { describe, expect, it } from 'vitest'
import {
  clearEnvCommand,
  quoteStartupArg
} from '../../../../agent-launch/startup/tui-agent-startup-shell'
import { withClaudeAgentViewPlugin } from './claude-agent-view-launch'

const MAC_PLUGIN_DIR =
  '/Users/dev/Library/Application Support/orca/claude-agent-view/843c8369f39e6a9d4c63/orca-agent-view'
const WIN_PLUGIN_DIR =
  'C:\\Users\\Jo Smith\\AppData\\Roaming\\orca\\claude-agent-view\\abc\\orca-agent-view'

describe('withClaudeAgentViewPlugin', () => {
  it('places --plugin-dir after permission and resume flags (#69344)', () => {
    expect(
      withClaudeAgentViewPlugin(
        "claude '--dangerously-skip-permissions' '--resume' 'session-1' '--fork-session'",
        MAC_PLUGIN_DIR,
        'posix'
      )
    ).toBe(
      `claude '--dangerously-skip-permissions' '--resume' 'session-1' '--fork-session' --plugin-dir '${MAC_PLUGIN_DIR}'`
    )

    expect(
      withClaudeAgentViewPlugin(
        "claude '--permission-mode' 'auto' '--resume' 'session-1'",
        MAC_PLUGIN_DIR,
        'posix'
      )
    ).toBe(
      `claude '--permission-mode' 'auto' '--resume' 'session-1' --plugin-dir '${MAC_PLUGIN_DIR}'`
    )

    expect(
      withClaudeAgentViewPlugin(
        'claude --allow-dangerously-skip-permissions --model opus',
        MAC_PLUGIN_DIR,
        'posix'
      )
    ).toBe(
      `claude --allow-dangerously-skip-permissions --model opus --plugin-dir '${MAC_PLUGIN_DIR}'`
    )

    expect(
      withClaudeAgentViewPlugin('claude --verbose --resume abc', MAC_PLUGIN_DIR, 'posix')
    ).toBe(`claude --verbose --resume abc --plugin-dir '${MAC_PLUGIN_DIR}'`)
  })

  it('appends --plugin-dir on a bare claude launch', () => {
    expect(withClaudeAgentViewPlugin('claude', '/tmp/plugin', 'posix')).toBe(
      "claude --plugin-dir '/tmp/plugin'"
    )
  })

  it('leaves --plugin-dir out of claude auth login (#74369)', () => {
    expect(withClaudeAgentViewPlugin('claude auth login', MAC_PLUGIN_DIR, 'posix')).toBe(
      'claude auth login'
    )
    expect(withClaudeAgentViewPlugin('claude auth login', WIN_PLUGIN_DIR, 'cmd')).toBe(
      'claude auth login'
    )
    expect(withClaudeAgentViewPlugin('& claude auth login', WIN_PLUGIN_DIR, 'powershell')).toBe(
      '& claude auth login'
    )
    expect(
      withClaudeAgentViewPlugin("claude --model opus 'auth' login", MAC_PLUGIN_DIR, 'posix')
    ).toBe("claude --model opus 'auth' login")
  })

  it('places --plugin-dir before a real -- option terminator while ignoring -- used as an option value', () => {
    expect(
      withClaudeAgentViewPlugin(
        "claude --dangerously-skip-permissions -- 'fix --resume'",
        MAC_PLUGIN_DIR,
        'posix'
      )
    ).toBe(
      `claude --dangerously-skip-permissions --plugin-dir '${MAC_PLUGIN_DIR}' -- 'fix --resume'`
    )

    expect(withClaudeAgentViewPlugin("claude -- 'prompt'", '/tmp/plugin', 'posix')).toBe(
      "claude --plugin-dir '/tmp/plugin' -- 'prompt'"
    )

    expect(
      withClaudeAgentViewPlugin(
        'claude --append-system-prompt -- --resume session-1',
        '/tmp/plugin',
        'posix'
      )
    ).toBe("claude --append-system-prompt -- --resume session-1 --plugin-dir '/tmp/plugin'")

    expect(
      withClaudeAgentViewPlugin(
        "claude --append-system-prompt -- -- 'prompt'",
        '/tmp/plugin',
        'posix'
      )
    ).toBe("claude --append-system-prompt -- --plugin-dir '/tmp/plugin' -- 'prompt'")
  })

  it('keeps the plugin path after Orca’s terminal MCP config token, a --prefill value of --, and a prompt', () => {
    expect(
      withClaudeAgentViewPlugin(
        "claude '--resume' 'sid' '--mcp-config=/a b/claude-1.json' -- hi",
        '/p',
        'posix'
      )
    ).toBe("claude '--resume' 'sid' '--mcp-config=/a b/claude-1.json' --plugin-dir '/p' -- hi")
    expect(withClaudeAgentViewPlugin("claude --prefill '--'", '/p', 'posix')).toBe(
      "claude --prefill '--' --plugin-dir '/p'"
    )
    expect(withClaudeAgentViewPlugin("claude --dsp 'fix it'", '/p', 'posix')).toBe(
      "claude --dsp 'fix it' --plugin-dir '/p'"
    )
  })

  it('quotes a Windows root with a space for PowerShell and cmd', () => {
    expect(
      withClaudeAgentViewPlugin(
        "& claude --permission-mode auto '--' 'hi'",
        WIN_PLUGIN_DIR,
        'powershell'
      )
    ).toBe(`& claude --permission-mode auto --plugin-dir '${WIN_PLUGIN_DIR}' '--' 'hi'`)
    expect(
      withClaudeAgentViewPlugin('claude --dangerously-skip-permissions', WIN_PLUGIN_DIR, 'cmd')
    ).toBe(`claude --dangerously-skip-permissions --plugin-dir "${WIN_PLUGIN_DIR}"`)
  })

  it('preserves setup prefixes, draft cleanup suffixes, and Windows shell quoting', () => {
    const posixSuffix = `; ${clearEnvCommand(['FOO'], 'posix')}`
    expect(
      withClaudeAgentViewPlugin(
        `cd '/repo/sub' && FOO=1 claude --dangerously-skip-permissions --resume abc${posixSuffix}`,
        MAC_PLUGIN_DIR,
        'posix'
      )
    ).toBe(
      `cd '/repo/sub' && FOO=1 claude --dangerously-skip-permissions --resume abc --plugin-dir '${MAC_PLUGIN_DIR}'${posixSuffix}`
    )

    const psSuffix = `; ${clearEnvCommand(['FOO'], 'powershell')}`
    expect(
      withClaudeAgentViewPlugin(
        `Set-Location -LiteralPath 'C:\\repo\\sub'; & 'claude' '--dangerously-skip-permissions' '--resume' 'abc'${psSuffix}`,
        "C:\\Users\\dev\\bob's plugin",
        'powershell'
      )
    ).toBe(
      `Set-Location -LiteralPath 'C:\\repo\\sub'; & 'claude' '--dangerously-skip-permissions' '--resume' 'abc' --plugin-dir 'C:\\Users\\dev\\bob''s plugin'${psSuffix}`
    )

    const cmdSuffix = ` & ${clearEnvCommand(['FOO'], 'cmd')}`
    expect(
      withClaudeAgentViewPlugin(
        `cd /d "C:\\repo" && claude --dangerously-skip-permissions --resume abc${cmdSuffix}`,
        'C:\\Users\\dev\\plugin dir',
        'cmd'
      )
    ).toBe(
      `cd /d "C:\\repo" && claude --dangerously-skip-permissions --resume abc --plugin-dir "C:\\Users\\dev\\plugin dir"${cmdSuffix}`
    )
  })

  it('leaves commands it can’t splice safely unchanged', () => {
    expect(withClaudeAgentViewPlugin('happy claude --resume abc', '/tmp/plugin', 'posix')).toBe(
      'happy claude --resume abc'
    )
    expect(
      withClaudeAgentViewPlugin('claude --resume abc && echo done', '/tmp/plugin', 'posix')
    ).toBe('claude --resume abc && echo done')
    expect(withClaudeAgentViewPlugin("claude `echo --` 'prompt'", '/tmp/plugin', 'posix')).toBe(
      "claude `echo --` 'prompt'"
    )
  })

  it('puts the plugin right after claude when the terminator can’t be found statically', () => {
    expect(withClaudeAgentViewPlugin('claude --model', '/tmp/plugin', 'posix')).toBe(
      "claude --plugin-dir '/tmp/plugin' --model"
    )
    expect(
      withClaudeAgentViewPlugin(
        'claude --% --dangerously-skip-permissions',
        'C:\\tmp\\plugin',
        'powershell'
      )
    ).toBe("claude --plugin-dir 'C:\\tmp\\plugin' --% --dangerously-skip-permissions")
    expect(withClaudeAgentViewPlugin("claude $CLAUDE_ARGS 'prompt'", '/tmp/plugin', 'posix')).toBe(
      "claude --plugin-dir '/tmp/plugin' $CLAUDE_ARGS 'prompt'"
    )
    expect(
      withClaudeAgentViewPlugin("claude --add-dir $HOME -- 'fix it'", '/tmp/plugin', 'posix')
    ).toBe("claude --plugin-dir '/tmp/plugin' --add-dir $HOME -- 'fix it'")
    expect(
      withClaudeAgentViewPlugin('claude "$CLAUDE_FLAG" --resume abc', '/tmp/plugin', 'posix')
    ).toBe('claude --plugin-dir \'/tmp/plugin\' "$CLAUDE_FLAG" --resume abc')
    expect(
      withClaudeAgentViewPlugin(
        "& claude --add-dir $var '--' 'hi'",
        'C:\\tmp\\plugin',
        'powershell'
      )
    ).toBe("& claude --plugin-dir 'C:\\tmp\\plugin' --add-dir $var '--' 'hi'")
    expect(withClaudeAgentViewPlugin('claude @claudeArgs', 'C:\\tmp\\plugin', 'powershell')).toBe(
      "claude --plugin-dir 'C:\\tmp\\plugin' @claudeArgs"
    )
    expect(
      withClaudeAgentViewPlugin('claude --add-dir %VAR% -- "hi"', 'C:\\tmp\\plugin', 'cmd')
    ).toBe('claude --plugin-dir "C:\\tmp\\plugin" --add-dir %VAR% -- "hi"')
  })

  it('treats quoted literals and Orca’s own quoting as static', () => {
    expect(
      withClaudeAgentViewPlugin("claude --resume abc 'price $5'", '/tmp/plugin', 'posix')
    ).toBe("claude --resume abc 'price $5' --plugin-dir '/tmp/plugin'")
    expect(
      withClaudeAgentViewPlugin(
        "claude --resume abc 'Fix $var and $(expr)'",
        'C:\\tmp\\plugin',
        'powershell'
      )
    ).toBe("claude --resume abc 'Fix $var and $(expr)' --plugin-dir 'C:\\tmp\\plugin'")
    expect(
      withClaudeAgentViewPlugin('claude --resume abc "100"^%" ok"', 'C:\\tmp\\plugin', 'cmd')
    ).toBe('claude --resume abc "100"^%" ok" --plugin-dir "C:\\tmp\\plugin"')
    expect(
      withClaudeAgentViewPlugin(
        `claude --prefill ${quoteStartupArg('Fix the bug!', 'cmd')}`,
        'C:\\tmp\\plugin',
        'cmd'
      )
    ).toBe('claude --prefill "Fix the bug!" --plugin-dir "C:\\tmp\\plugin"')
  })
})
