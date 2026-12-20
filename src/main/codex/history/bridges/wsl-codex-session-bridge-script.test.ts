import { describe, expect, it } from 'vitest'
import {
  buildWslCodexSessionBridgeShellCommand,
  WSL_CODEX_SESSION_BRIDGE_SCRIPT
} from './wsl-codex-session-bridge-script'

describe('WSL_CODEX_SESSION_BRIDGE_SCRIPT', () => {
  it('matches both .jsonl and .jsonl.zst rollouts in all three find commands and pending marker case', () => {
    const command = buildWslCodexSessionBridgeShellCommand({
      systemSessionsRoot: '/home/user/.codex/sessions',
      managedSessionsRoot: '/home/user/.orca/codex/sessions',
      indexPendingRoot: '/home/user/.orca/codex/pending'
    })

    for (const script of [WSL_CODEX_SESSION_BRIDGE_SCRIPT, command]) {
      expect(script).not.toContain("-type f -name '*.jsonl' -print0")
      expect(
        script.match(/-type f \\\( -name '\*\.jsonl' -o -name '\*\.jsonl\.zst' \\\) -print0/g)
      ).toHaveLength(3)
      expect(script).toContain('on:rollout-*.jsonl | on:rollout-*.jsonl.zst)')
    }
  })
})
