import { describe, expect, it } from 'vitest'
import { nativeChatToolLineLabel } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-line-label'
import {
  mobileNativeChatLooksLikeCommand,
  mobileNativeChatStepCommandDetail,
  mobileNativeChatStepDescription,
  mobileNativeChatStepHasHiddenCommand,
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

  it('keeps assignment-only commands and clipped remainders non-blank', () => {
    expect(mobileNativeChatTidyCommand('FOO=bar')).toBe('FOO=bar')
    expect(mobileNativeChatTidyCommand('FOO=bar &')).toBe('FOO=bar &')
    expect(mobileNativeChatTidyCommand('FOO=bar # note')).toBe('FOO=bar # note')
    const clippedAtBoundary = `FOO=${'a'.repeat(74)} …`
    expect(mobileNativeChatTidyCommand(clippedAtBoundary)).toBe(clippedAtBoundary)
  })

  it('tells a label from a command', () => {
    expect(mobileNativeChatLooksLikeCommand('Sleep 20 seconds then print done')).toBe(false)
    expect(mobileNativeChatLooksLikeCommand('R=/Users/a/readiness-scan')).toBe(true)
    expect(mobileNativeChatLooksLikeCommand('sleep 20 && echo done')).toBe(true)
  })
})

describe('mobileNativeChatStepCommandDetail', () => {
  it('preserves a short shell command hidden behind its description or tidied prefix', () => {
    const describedInput = { command: 'git status', description: 'Check working tree' }
    const describedLabel = nativeChatToolLineLabel({
      type: 'tool-call',
      name: 'Bash',
      input: describedInput,
      state: 'running'
    })
    expect(describedLabel.commandDetail).toBeNull()
    const commandDetail = mobileNativeChatStepCommandDetail(describedLabel)
    const description = mobileNativeChatStepDescription(describedInput)
    expect(commandDetail).toBe('git status')
    expect(
      mobileNativeChatStepHasHiddenCommand({
        commandDetail,
        description,
        target: description ?? describedLabel.target
      })
    ).toBe(true)

    const tidiedLabel = nativeChatToolLineLabel({
      type: 'tool-call',
      name: 'Bash',
      input: { command: 'cd /repo && git status' },
      state: 'running'
    })
    expect(
      mobileNativeChatStepHasHiddenCommand({
        commandDetail: mobileNativeChatStepCommandDetail(tidiedLabel),
        description: null,
        target: mobileNativeChatTidyCommand(tidiedLabel.target)
      })
    ).toBe(true)

    const plainLabel = nativeChatToolLineLabel({
      type: 'tool-call',
      name: 'Bash',
      input: { command: 'git status' },
      state: 'running'
    })
    expect(
      mobileNativeChatStepHasHiddenCommand({
        commandDetail: mobileNativeChatStepCommandDetail(plainLabel),
        description: null,
        target: mobileNativeChatTidyCommand(plainLabel.target)
      })
    ).toBe(false)
  })

  it('prefers the full unwrapped command over a clipped row target', () => {
    const inner = `curl -s https://api.example.com/v1/items?page=1 | jq '.items[] | {id, name, owner}' | head -n 40`
    const label = nativeChatToolLineLabel({
      type: 'tool-call',
      name: 'Bash',
      input: { command: `bash -lc "${inner}"` },
      state: 'completed'
    })
    expect(label.commandDetail).toBeNull()
    expect(label.target).not.toBe(inner)
    expect(mobileNativeChatStepCommandDetail(label)).toBe(inner)
  })
})
