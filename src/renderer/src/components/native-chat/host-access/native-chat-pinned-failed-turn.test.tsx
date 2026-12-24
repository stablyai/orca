// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { NativeChatHostSetupContext } from './native-chat-host-setup'
import { NativeChatTranscriptSignInNotice } from './NativeChatSignInRow'

const host = vi.hoisted(() => ({ reply: {}, signedInto: [''] }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (original) => ({
  ...(await original<object>()),
  callRuntimeRpc: async () => host.reply
}))
vi.mock('@/lib/provider-accounts/claude-account-sign-in', () => ({
  signInToClaudeAccount: async (accountId: string) => {
    host.signedInto.push(accountId)
    return true
  }
}))

const account = (id: string) => ({
  id,
  email: `${id}@example.test`,
  authMethod: 'subscription-oauth' as const,
  managedAuthPath: '',
  createdAt: 1,
  lastAuthenticatedAt: 1,
  updatedAt: 1
})

beforeEach(() => {
  host.signedInto = []
  useAppStore.setState({
    settings: {
      ...getDefaultSettings('/home/test'),
      claudeManagedAccounts: [account('acct-a'), account('acct-b')],
      activeClaudeManagedAccountId: 'acct-b'
    }
  })
})
afterEach(cleanup)

async function showFailedTurn(reply: object): Promise<void> {
  host.reply = { item: null, launchedAccountId: 'acct-a', ...reply }
  render(
    <TooltipProvider>
      <NativeChatHostSetupContext
        value={{
          signIn: null,
          install: null,
          savedAccountChat: { agent: 'claude', sessionId: 's1', failure: null, failureRows: 1 }
        }}
      >
        <NativeChatTranscriptSignInNotice
          agentName="Claude"
          account="managed"
          rowId="failed-row"
          fallback={() => null}
        />
      </NativeChatHostSetupContext>
    </TooltipProvider>
  )
  await act(async () => {})
}

const signIn = () => act(async () => screen.getByRole('button').click())

it('a pinned chat never promises the selected account for its next message', async () => {
  await showFailedTurn({ accountPinned: true })
  expect(document.body.textContent).toContain("Claude isn't signed in on acct-a@example.test.")
  expect(document.body.textContent).not.toContain('acct-b')
  await signIn()
  expect(host.signedInto).toEqual(['acct-a'])
  expect(document.body.textContent).toBe('Signed in. Send again.')
})

it('a chat with no pin still names the selected account its next message uses', async () => {
  await showFailedTurn({})
  expect(document.body.textContent).toContain('Your next message uses acct-b@example.test.')
  await signIn()
  expect(document.body.textContent).toBe('Signed in. Your next message uses acct-b@example.test.')
})
