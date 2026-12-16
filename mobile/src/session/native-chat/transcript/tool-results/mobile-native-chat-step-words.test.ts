import { describe, expect, it } from 'vitest'
import {
  mobileNativeChatLooksLikeCommand,
  mobileNativeChatTidyCommand
} from './mobile-native-chat-step-words'

describe('mobileNativeChatTidyCommand', () => {
  it('cuts a command to what it runs', () => {
    expect(mobileNativeChatTidyCommand(`TMPDIR=$(mktemp -d) trap 'rm -rf "$TMPDIR"' EXIT`)).toBe(
      `trap 'rm -rf "$TMPDIR"' EXIT`
    )
    expect(mobileNativeChatTidyCommand('cd /repo && pnpm test --filter mobile')).toBe(
      'pnpm test --filter mobile'
    )
    expect(
      mobileNativeChatTidyCommand(
        'R=/a/b; end=$(( $(date +%s) + 600 )); while [ 1 ]; do sleep 30; done'
      )
    ).toBe('while [ 1 ]; do sleep 30; done')
    expect(mobileNativeChatTidyCommand('FOO="a b" BAR=1 node x.js')).toBe('node x.js')
    expect(mobileNativeChatTidyCommand('\n\ngit log --oneline -5\ngit status')).toBe(
      'git log --oneline -5'
    )
  })

  it('tells a label from a command', () => {
    expect(mobileNativeChatLooksLikeCommand('Sleep 20 seconds then print done')).toBe(false)
    expect(mobileNativeChatLooksLikeCommand('R=/Users/a/readiness-scan')).toBe(true)
    expect(mobileNativeChatLooksLikeCommand('sleep 20 && echo done')).toBe(true)
  })
})
