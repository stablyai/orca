import { memo } from 'react'
import { fireEvent, render, within, type RenderResult } from '@testing-library/react'
import { expect, vi } from 'vitest'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { searchHit } from '../../../../../../shared/ai-vault/search/ai-vault-search-test-fixture'
import { TooltipProvider } from '@/components/ui/tooltip'
import { SessionInlineDetails } from '../session-list/AiVaultSessionDetails'
import { SessionAccountSection } from './AiVaultSessionAccount'
import { useAiVaultSessionAccount } from './ai-vault-session-account'
import { aiVaultSearchHitToSession } from '../search/ai-vault-search-session'

const accountRenders = new Map<string, number>()
export const AccountCard = memo(function AccountCard({ session }: { session: AiVaultSession }) {
  const label = useAiVaultSessionAccount(session)
  accountRenders.set(session.id, (accountRenders.get(session.id) ?? 0) + 1)
  return (
    <div data-testid={session.id}>
      <SessionAccountSection accountLabel={label} />
    </div>
  )
})

export function accountSettings(size = 1): GlobalSettings {
  return {
    ...getDefaultSettings('/session-account-render'),
    activeClaudeManagedAccountId: 'different-selection',
    activeCodexManagedAccountId: 'different-selection',
    claudeManagedAccounts: Array.from({ length: size }, (_, index) => ({
      id: `claude-${index}`,
      email: `claude-${index}@example.com`,
      managedAuthPath: `/accounts/claude-${index}`,
      authMethod: 'unknown' as const,
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1
    })),
    codexManagedAccounts: Array.from({ length: size }, (_, index) => ({
      id: `codex-${index}`,
      email: `codex-${index}@example.com`,
      managedHomePath: `/accounts/codex-${index}`,
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1
    }))
  }
}

export function recordedSession(agent: 'claude' | 'codex', index = 0): AiVaultSession {
  return {
    ...aiVaultSearchHitToSession(searchHit(), 'local'),
    id: `${agent}-${index}`,
    agent,
    accountHome: {
      variable: agent === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME',
      path: `/accounts/${agent}-${index}`
    }
  }
}

export function details(sessions: AiVaultSession[]): RenderResult & {
  account(id: string): ReturnType<typeof within>
  unknown(id: string): void
} {
  const resume = vi.fn()
  const panel = render(
    <TooltipProvider>
      {sessions.map((session) => (
        <div key={session.id} data-testid={session.id}>
          <SessionInlineDetails
            id={`details-${session.id}`}
            session={session}
            vaultScope="all"
            worktreeInfo={{ status: 'active', label: 'feature', path: '/repo/feature' }}
            resumeActions={{
              worktree: { worktreeId: null, disabled: true },
              newTab: { worktreeId: 'repo', disabled: false }
            }}
            onResumeInWorktree={resume}
            onResumeInNewTab={resume}
          />
        </div>
      ))}
    </TooltipProvider>
  )
  const account = (id: string) => {
    const card = panel.getByTestId(id)
    const section = within(card).getByText('Account').closest('section')
    if (!section) {
      throw new Error('Missing Account section')
    }
    expect(section.previousElementSibling?.textContent).toContain('Worktree')
    return within(section)
  }
  const unknown = (id: string) => {
    expect(account(id).getByText('Unknown').className).toContain('text-muted-foreground')
    resume.mockClear()
    fireEvent.click(
      within(panel.getByTestId(id)).getByRole('button', { name: 'Resume in New Tab' })
    )
    expect(resume).toHaveBeenCalledTimes(1)
  }
  return { ...panel, account, unknown }
}
