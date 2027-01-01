import { describe, expect, it } from 'vitest'
import { titleSemanticSignature } from './terminal-tab-title-classification'

describe('titleSemanticSignature', () => {
  it('changes when a shell title transitions to an explicit-title agent without a spinner', () => {
    const shellSig = titleSemanticSignature('zsh')

    expect(titleSemanticSignature('Prime Agent')).not.toBe(shellSig)
    expect(titleSemanticSignature('Command Code')).not.toBe(shellSig)
    expect(titleSemanticSignature('task - qwen-code')).not.toBe(shellSig)
    expect(titleSemanticSignature('Agent Teams')).not.toBe(shellSig)
  })

  it('changes when a spinner title transitions to an explicit-title agent', () => {
    const genericSpinnerSig = titleSemanticSignature('\u280b Working on tests')

    expect(titleSemanticSignature('\u280b OpenClaw')).not.toBe(genericSpinnerSig)
    expect(titleSemanticSignature('\u280b Prime Agent')).not.toBe(genericSpinnerSig)
    expect(titleSemanticSignature('\u280b Command Code')).not.toBe(genericSpinnerSig)
    expect(titleSemanticSignature('\u280b task - qwen-code')).not.toBe(genericSpinnerSig)
    expect(titleSemanticSignature('\u280b Claude Agent Teams')).not.toBe(genericSpinnerSig)
  })

  it('keeps display-only title updates within the same semantic agent state identical', () => {
    expect(titleSemanticSignature('\u280b Working on A')).toBe(
      titleSemanticSignature('\u280c Working on B')
    )
    expect(titleSemanticSignature('Prime Agent: Task A')).toBe(
      titleSemanticSignature('Prime Agent: Task B')
    )
    expect(titleSemanticSignature('\u280b OpenClaw: Task A')).toBe(
      titleSemanticSignature('\u280c OpenClaw: Task B')
    )
  })
})
