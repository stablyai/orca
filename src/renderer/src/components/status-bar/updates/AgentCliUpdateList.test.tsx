// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as httpLinkRouting from '@/lib/browser/navigation/http-link-routing'
import { agentCliReleaseNotesUrl } from '../../../../../shared/agent-launch/installation/agent-cli-release-notes'
import {
  AgentCliUpdateList,
  type AgentCliUpdateGroup,
  type AgentCliUpdateRow
} from './AgentCliUpdateList'

const prevApi = window.api

const makeRow = (
  agent: AgentCliUpdateRow['agent'],
  overrides: Partial<AgentCliUpdateRow> = {}
): AgentCliUpdateRow => ({
  hostKey: '',
  agent,
  update: {
    agent,
    installedVersion: '0.18.0',
    latestVersion: '1.0.3',
    command: `${agent} update`,
    runnable: true
  },
  run: null,
  ...overrides
})

describe('AgentCliUpdateList', () => {
  afterEach(() => {
    cleanup()
    window.api = prevApi
    vi.restoreAllMocks()
  })

  it('stays dismissible while updating, hides manual commands behind Copy + trailing disclosure, and toggles failed error drawer', async () => {
    const writeClipboardText = vi.fn(async () => {})
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests stub only clipboard write.
    window.api = {
      ...window.api,
      ui: { ...window.api?.ui, writeClipboardText }
    } as unknown as typeof window.api

    const onUpdate = vi.fn()
    const onUpdateAll = vi.fn()
    const onDismiss = vi.fn()

    const groups: AgentCliUpdateGroup[] = [
      {
        hostKey: '',
        label: null,
        rows: [
          makeRow('codex', { run: { phase: 'running' } }),
          makeRow('omp', {
            run: {
              phase: 'failed',
              output: 'npm ERR! EACCES: permission denied',
              finishedAt: 1000
            }
          }),
          makeRow('kimi', {
            update: {
              agent: 'kimi',
              installedVersion: '0.18.0',
              latestVersion: '2.10.0',
              command: 'curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash',
              runnable: false
            }
          })
        ]
      }
    ]

    render(
      <AgentCliUpdateList
        groups={groups}
        onUpdate={onUpdate}
        onUpdateAll={onUpdateAll}
        onDismiss={onDismiss}
      />
    )

    // Header dismiss works even while an update is running.
    expect(screen.getByText('CLI updates')).toBeTruthy()
    expect(screen.getByText('This computer')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(onDismiss).toHaveBeenCalledTimes(1)

    // Single failed row does NOT render a redundant footer "Retry failed (1)" button.
    expect(screen.queryByRole('button', { name: /Retry failed/i })).toBeNull()

    // Manual command is hidden by default behind Copy + trailing disclosure chevron.
    expect(screen.queryByText(/curl -fsSL/)).toBeNull()
    expect(screen.getByText('→ 2.10.0')).toBeTruthy()

    const showCmd = screen.getByRole('button', { name: /Show command/i })
    expect(showCmd.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(showCmd)
    expect(showCmd.getAttribute('aria-expanded')).toBe('true')
    const cmdId = showCmd.getAttribute('aria-controls')!
    expect(document.getElementById(cmdId)?.textContent).toContain(
      'curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash'
    )

    // Copy transitions button to Copied.
    fireEvent.click(screen.getByRole('button', { name: /Copy, Kimi Code/i }))
    await act(() => Promise.resolve())
    expect(writeClipboardText).toHaveBeenCalledWith(
      'curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash'
    )
    expect(screen.getByRole('button', { name: /Copied, Kimi Code/i })).toBeTruthy()

    // Clicking Failed toggles the inline error details drawer.
    expect(screen.queryByText(/EACCES/)).toBeNull()
    const failedBtn = screen.getByRole('button', { name: /Failed, OMP/i })
    expect(failedBtn.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(failedBtn)
    expect(failedBtn.getAttribute('aria-expanded')).toBe('true')
    const errId = failedBtn.getAttribute('aria-controls')!
    expect(document.getElementById(errId)?.textContent).toContain('EACCES: permission denied')
  })

  it('gates Retry failed (N) to failed.length > 1 and Update all (N) to startable.length > 1 across hosts', () => {
    const onUpdate = vi.fn()
    const onUpdateAll = vi.fn()
    const onRetryFailed = vi.fn()
    const onDismiss = vi.fn()

    const { rerender } = render(
      <AgentCliUpdateList
        groups={[
          {
            hostKey: '',
            label: 'This computer',
            rows: [
              makeRow('claude', {
                run: { phase: 'failed', output: 'err 1', finishedAt: 1 }
              })
            ]
          },
          {
            hostKey: 'build-box',
            label: 'build-box',
            rows: [
              makeRow('codex', {
                hostKey: 'build-box',
                run: { phase: 'failed', output: 'err 2', finishedAt: 2 }
              })
            ]
          }
        ]}
        onUpdate={onUpdate}
        onUpdateAll={onUpdateAll}
        onRetryFailed={onRetryFailed}
        onDismiss={onDismiss}
      />
    )

    expect(screen.getByText('2 machines')).toBeTruthy()
    expect(screen.getByText('This computer')).toBeTruthy()
    expect(screen.getByText('build-box')).toBeTruthy()
    const retryAll = screen.getByRole('button', { name: 'Retry failed (2)' })
    expect(screen.queryByRole('button', { name: /Update all/i })).toBeNull()
    fireEvent.click(retryAll)
    expect(onRetryFailed).toHaveBeenCalledTimes(1)

    rerender(
      <AgentCliUpdateList
        groups={[
          {
            hostKey: '',
            label: null,
            rows: [makeRow('claude'), makeRow('codex')]
          }
        ]}
        onUpdate={onUpdate}
        onUpdateAll={onUpdateAll}
        onDismiss={onDismiss}
      />
    )

    const updateAll = screen.getByRole('button', { name: 'Update all (2)' })
    expect(screen.queryByRole('button', { name: /Retry failed/i })).toBeNull()
    fireEvent.click(updateAll)
    expect(onUpdateAll).toHaveBeenCalledTimes(1)
  })

  it('renders a flush-left All CLIs up to date empty state with dismiss', () => {
    const onDismiss = vi.fn()
    render(
      <AgentCliUpdateList
        groups={[]}
        onUpdate={vi.fn()}
        onUpdateAll={vi.fn()}
        onDismiss={onDismiss}
      />
    )
    expect(screen.getByText('CLI updates')).toBeTruthy()
    expect(screen.getByText('All CLIs up to date')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('links available update versions to release notes without triggering update or marking focus recovery, and omits links during active/failed runs', () => {
    const openLink = vi
      .spyOn(httpLinkRouting, 'openOwnedHttpLink')
      .mockReturnValue('system-browser')
    const onUpdate = vi.fn()

    render(
      <AgentCliUpdateList
        groups={[
          {
            hostKey: '',
            label: null,
            rows: [
              makeRow('claude', {
                update: {
                  agent: 'claude',
                  installedVersion: '1.0.0',
                  latestVersion: '1.2.3',
                  command: 'claude update',
                  runnable: true
                }
              }),
              makeRow('kimi', {
                update: {
                  agent: 'kimi',
                  installedVersion: '0.18.0',
                  latestVersion: '2.10.0',
                  command: 'curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash',
                  runnable: false
                }
              }),
              makeRow('cursor', {
                update: {
                  agent: 'cursor',
                  installedVersion: '0.45.0',
                  latestVersion: '0.46.0',
                  command: 'https://cursor.com/downloads',
                  runnable: false
                }
              }),
              makeRow('codex', { run: { phase: 'running' } }),
              makeRow('goose', { run: { phase: 'queued' } }),
              makeRow('omp', {
                run: { phase: 'failed', output: 'boom', finishedAt: 1000 }
              })
            ]
          },
          {
            hostKey: 'build-box',
            label: 'build-box',
            rows: [
              makeRow('devin', {
                hostKey: 'build-box',
                update: {
                  agent: 'devin',
                  installedVersion: '0.1.0',
                  latestVersion: '0.2.0',
                  command: 'devin update',
                  runnable: true
                }
              })
            ]
          }
        ]}
        onUpdate={onUpdate}
        onUpdateAll={vi.fn()}
      />
    )

    const expectedLinks: readonly {
      agent: AgentCliUpdateRow['agent']
      name: string
      title: string
      text: string
    }[] = [
      {
        agent: 'claude',
        name: 'Release notes, Claude Code',
        title: 'Release notes (1.0.0 → 1.2.3)',
        text: '→ 1.2.3'
      },
      {
        agent: 'kimi',
        name: 'Release notes, Kimi Code',
        title: 'Release notes (0.18.0 → 2.10.0)',
        text: '→ 2.10.0'
      },
      {
        agent: 'cursor',
        name: 'Release notes, Cursor CLI',
        title: 'Release notes (0.45.0 → 0.46.0)',
        text: '→ 0.46.0'
      },
      {
        agent: 'devin',
        name: 'Release notes, Devin CLI on build-box',
        title: 'Release notes (0.1.0 → 0.2.0)',
        text: '→ 0.2.0'
      }
    ]

    for (const item of expectedLinks) {
      const link = screen.getByRole('link', { name: item.name })
      expect(link.getAttribute('href')).toBe(agentCliReleaseNotesUrl(item.agent))
      expect(link.getAttribute('target')).toBe('_blank')
      expect(link.getAttribute('rel')).toBe('noopener noreferrer')
      expect(link.getAttribute('title')).toBe(item.title)
      expect(link.textContent).toBe(item.text)
      expect(link.hasAttribute('data-attention-row-action')).toBe(false)
    }

    // Active and failed rows do not show pre-update release notes links.
    expect(screen.queryByRole('link', { name: /Codex CLI/i })).toBeNull()
    expect(screen.queryByRole('link', { name: /Goose CLI/i })).toBeNull()
    expect(screen.queryByRole('link', { name: /OMP/i })).toBeNull()

    fireEvent.click(screen.getByRole('link', { name: 'Release notes, Claude Code' }))
    expect(openLink).toHaveBeenCalledTimes(1)
    expect(openLink).toHaveBeenCalledWith(
      agentCliReleaseNotesUrl('claude'),
      expect.objectContaining({ allowRemoteInApp: true })
    )
    expect(onUpdate).not.toHaveBeenCalled()
  })
})
