import { describe, expect, it } from 'vitest'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import type { PaneForegroundAgentEntry } from '@/store/slices/agent-status/pane-authority/pane-foreground-agent'
import { resolveCtrlDeleteEncodingForPane } from './terminal-ctrl-delete'

const tabId = 'tab-1'
const leafId = '11111111-1111-4111-8111-111111111111'
const paneKey = makePaneKey(tabId, leafId)

function resolve(args: {
  foreground?: PaneForegroundAgentEntry
  launchAgentType?: AgentType
  title?: string
  buffer?: 'normal' | 'alternate'
}) {
  return resolveCtrlDeleteEncodingForPane(
    {
      runtimePaneTitlesByTabId: args.title ? { [tabId]: { 1: args.title } } : {},
      paneForegroundAgentByPaneKey: { [paneKey]: args.foreground },
      agentLaunchConfigByPaneKey: {
        [paneKey]: args.launchAgentType
          ? { identity: { agentType: args.launchAgentType } }
          : undefined
      }
    },
    tabId,
    { id: 1, leafId, terminal: { buffer: { active: { type: args.buffer ?? 'normal' } } } }
  )
}

describe('resolveCtrlDeleteEncodingForPane', () => {
  it("sends ESC d only to an opted-in agent's normal buffer, behind shell and revocation vetoes", () => {
    const claude: PaneForegroundAgentEntry = { agent: 'claude', shellForeground: false }
    expect(resolve({ foreground: claude })).toBe('esc-d')
    expect(resolve({ launchAgentType: 'claude' })).toBe('esc-d')
    expect(resolve({ title: '✳ Claude Code' })).toBe('esc-d')
    expect(resolve({ foreground: claude, buffer: 'alternate' })).toBeNull()
    expect(
      resolve({ foreground: { agent: 'kimi', shellForeground: false }, launchAgentType: 'claude' })
    ).toBeNull()
    expect(resolve({ foreground: { agent: 'codex', shellForeground: false } })).toBeNull()
    expect(
      resolve({ foreground: { agent: null, shellForeground: true }, launchAgentType: 'claude' })
    ).toBeNull()
    expect(
      resolve({
        foreground: { agent: null, routingRevoked: true, shellForeground: false },
        title: '✳ Claude Code'
      })
    ).toBeNull()
    expect(resolve({})).toBeNull()
  })
})
