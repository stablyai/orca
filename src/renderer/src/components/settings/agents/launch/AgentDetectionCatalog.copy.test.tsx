// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { getAgentCatalog, type AgentCatalogEntry } from '@/lib/agent-catalog/agent-catalog'
import { AgentDetectionCatalog } from './AgentDetectionCatalog'

afterEach(cleanup)

const catalog = getAgentCatalog()
const named = (id: string): AgentCatalogEntry => catalog.find((agent) => agent.id === id)!

const rowProps = (agent: AgentCatalogEntry, isDetected: boolean) => ({
  agentId: agent.id,
  label: agent.label,
  homepageUrl: agent.homepageUrl,
  defaultCmd: agent.cmd,
  defaultArgs: '',
  defaultEnv: {},
  isDetected,
  isEnabled: true,
  cmdOverride: undefined,
  argsOverride: '',
  envOverride: {},
  onSetEnabled: () => {},
  onSaveOverride: () => {},
  onSaveArgs: () => {},
  onSaveEnv: () => {}
})

/** Claude is installed and Codex is not; `copied` has one copy. */
function renderCatalog(copied?: 'claude' | 'codex') {
  render(
    <TooltipProvider>
      <AgentDetectionCatalog
        detectedAgents={[named('claude')]}
        undetectedAgents={[named('codex')]}
        detectionPending={false}
        detectionFailed={false}
        isRefreshing={false}
        activeServerEnvironmentId={null}
        activeServerName={null}
        onRefresh={() => {}}
        getRowProps={rowProps}
        getCopyRows={(agent, isDetected) =>
          agent.id === copied
            ? [
                {
                  ...rowProps(agent, isDetected),
                  rowId: `${agent.id}.work`,
                  label: 'Work setup',
                  copy: { baseLabel: agent.label, identity: null, onDelete: () => {} }
                }
              ]
            : []
        }
      />
    </TooltipProvider>
  )
  return screen.getByRole('button', { name: /not detected/i })
}

it("shows a copy whose agent is not detected, and still folds the section away on the user's click", () => {
  const section = renderCatalog('codex')
  expect(section.getAttribute('aria-expanded')).toBe('true')
  expect(screen.getByText('Work setup').closest('[hidden]')).toBeNull()
  fireEvent.click(section)
  expect(section.getAttribute('aria-expanded')).toBe('false')
})

it.each([undefined, 'claude'] as const)(
  'keeps the undetected agents folded when none of them has a copy (copy of: %s)',
  (copied) => {
    expect(renderCatalog(copied).getAttribute('aria-expanded')).toBe('false')
  }
)
