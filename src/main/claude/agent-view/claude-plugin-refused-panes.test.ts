import { describe, expect, it } from 'vitest'
import { claudePluginRefusedForPane } from './claude-plugin-refused-panes'
import { createClaudeCliFlagSupport } from '../cli-capabilities/claude-cli-flag-support'

describe('claudePluginRefusedForPane', () => {
  it('recognizes a reattached pane from its session folder after the launch mark is gone', () => {
    const support = createClaudeCliFlagSupport({
      probe: async () => '2.1.325',
      keyOf: async (command, cwd) => `${command}:${cwd}`,
      budgetMs: 1000,
      now: () => 0
    })
    support.observeExit(
      { command: '/bin/claude', cwd: '/project', env: { CLAUDE_CONFIG_DIR: '/accounts/work' } },
      new Error(
        "Error: --plugin-dir, CLAUDE_CODE_PLUGIN_DIRS are disabled by your organization's managed settings (disableSideloadFlags)."
      )
    )
    return new Promise<void>((resolve) => setImmediate(resolve)).then(() => {
      expect(
        claudePluginRefusedForPane(
          'tab-1:leaf-1',
          '/accounts/work/projects/-project/session.jsonl',
          support
        )
      ).toBe(true)
      expect(
        claudePluginRefusedForPane(
          'tab-1:leaf-1',
          '/accounts/personal/projects/-project/session.jsonl',
          support
        )
      ).toBe(false)
    })
  })
})
