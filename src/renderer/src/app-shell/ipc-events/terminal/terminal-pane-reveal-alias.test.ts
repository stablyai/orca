import { expect, it } from 'vitest'
import type { TerminalPaneRevealTarget } from '../../../../../shared/workspace-layout/terminal-surfaces/terminal-pane-reveal'
import { windowRevealTarget } from './terminal-pane-reveal-alias'

const target = (tabId: string): TerminalPaneRevealTarget => ({
  worktreeId: 'repo::/srv/app',
  tabId,
  leafId: null,
  executionHostId: 'runtime:env'
})

it('maps a paired chat alias to its chat tab instead of a terminal mirror', () => {
  expect(windowRevealTarget(target('agent-session:chat-1'), 'env')).toEqual({
    target: { ...target('agent-session:chat-1'), tabId: 'structured-agent-session-chat-1' },
    chat: true
  })
})

it('keeps terminal tab mapping unchanged', () => {
  expect(windowRevealTarget(target('tab::leaf'), 'env')).toEqual({
    target: { ...target('tab::leaf'), tabId: 'web-terminal-tab%3A%3Aleaf' },
    chat: false
  })
})
