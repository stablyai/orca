import { describe, expect, it } from 'vitest'
import { clearEnvCommand } from '../../../../agent-launch/startup/tui-agent-startup-shell'
import { withClaudeAgentViewPlugin } from './claude-agent-view-launch'

const MAC_PLUGIN_DIR =
  '/Users/dev/Library/Application Support/orca/claude-agent-view/843c8369f39e6a9d4c63/orca-agent-view'
const WIN_PLUGIN_DIR =
  'C:\\Users\\Jo Smith\\AppData\\Roaming\\orca\\claude-agent-view\\abc\\orca-agent-view'

describe('withClaudeAgentViewPlugin', () => {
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
})
