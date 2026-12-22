import { describe, expect, it } from 'vitest'
import { nativeChatToolLineLabel } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-line-label'
import {
  mobileNativeChatStepCommandDetail,
  mobileNativeChatStepHasHiddenCommand
} from './mobile-native-chat-step-words'

describe('mobileNativeChatStepCommandDetail', () => {
  it('preserves a short shell command hidden behind its description or tidied prefix', () => {
    const describedInput = { command: 'git status', description: 'Check working tree' }
    const describedLabel = nativeChatToolLineLabel({
      type: 'tool-call',
      name: 'Bash',
      input: describedInput,
      state: 'running'
    })
    const commandDetail = mobileNativeChatStepCommandDetail(describedLabel)
    expect(describedLabel).toMatchObject({ target: 'Check working tree', described: true })
    expect(commandDetail).toBe('git status')
    expect(
      mobileNativeChatStepHasHiddenCommand({
        commandDetail,
        description: describedLabel.target,
        target: describedLabel.target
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
        target: tidiedLabel.target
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
        target: plainLabel.target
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
    expect(mobileNativeChatStepCommandDetail(label)).toBe(inner)
  })

  it('opens a generic row to the full command it carries, so its chevron never leads to an empty sheet', () => {
    const command = 'echo '.padEnd(160, 'x')
    const label = nativeChatToolLineLabel({
      type: 'tool-call',
      name: 'Run long shell',
      input: { command },
      state: 'running'
    })
    expect(label.command).toBe(false)
    expect(label.target).not.toBe(command)
    expect(mobileNativeChatStepCommandDetail(label)).toBe(command)

    const plain = nativeChatToolLineLabel({
      type: 'tool-call',
      name: 'Run long shell',
      input: { query: 'nothing to run' },
      state: 'running'
    })
    expect(plain.commandDetail).toBeNull()
    expect(mobileNativeChatStepCommandDetail(plain)).toBeNull()
  })
})
