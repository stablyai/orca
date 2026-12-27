import { TUI_AGENT_DISPLAY_NAMES } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { useProviderAccountList } from '../status-bar/accounts/use-provider-account-list'
import { getClaudeAccountRosterSyncKey } from '../status-bar/accounts/provider-account-sync-key'
import { useRemoteClaudeAccounts } from './use-remote-claude-accounts'
import { emptyClaudeAccountsState } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import { runtimeTargetSupportsCapability } from '@/runtime/rpc/compatibility/runtime-target-capability'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { createAgentSessionOperationId } from '@/runtime/hosted-terminals/creation/agent-launch/agent-session-operation-id'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { getRemoteRuntimePtyOwner } from '@/runtime/hosted-terminals/identity/remote-runtime-pty-owner'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { ClaudeAccountMarker } from './ClaudeSessionAccountPicker'
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '../ui/dropdown-menu'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { CLAUDE_SESSION_ACCOUNT_CAPABILITY } from '../../../../shared/agent-session/lifecycle/accounts/claude-session-account'
import { CLAUDE_SESSION_ACCOUNT_ID_ENV } from '../../../../shared/agent-accounts/claude/claude-profile-routing'

const EMPTY = emptyClaudeAccountsState()

function useAccounts(target: RuntimeClientTarget) {
  const remote = useRemoteClaudeAccounts(target)
  const syncKey = useAppStoreKey('settings', (settings) =>
    target.kind === 'local' ? getClaudeAccountRosterSyncKey(settings) : ''
  )
  const local = useProviderAccountList('claude', target, syncKey, EMPTY, target.kind === 'local')
  const accounts = target.kind === 'local' ? local.accounts : (remote ?? EMPTY)
  return useMemo(
    () =>
      accounts.accounts
        .filter((account) => account.managedAuthRuntime !== 'wsl')
        .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)),
    [accounts]
  )
}

export function ClaudeTerminalAccountMenu({
  worktreeId,
  groupId,
  executionHostId,
  disabled
}: {
  worktreeId: string
  groupId: string
  executionHostId: string
  disabled?: boolean
}) {
  const target = useMemo(
    () => structuredAgentSessionTargetForHost(executionHostId),
    [executionHostId]
  )
  return target ? (
    <AccountMenu target={target} worktreeId={worktreeId} groupId={groupId} disabled={disabled} />
  ) : null
}

async function requireAccountChoice(target: RuntimeClientTarget): Promise<void> {
  if (!(await runtimeTargetSupportsCapability(target, CLAUDE_SESSION_ACCOUNT_CAPABILITY))) {
    throw new Error('unsupported')
  }
}

function AccountMenu({
  target,
  worktreeId,
  groupId,
  disabled
}: {
  target: RuntimeClientTarget
  worktreeId: string
  groupId: string
  disabled?: boolean
}) {
  const t = useTranslate()
  const accounts = useAccounts(target)
  const [launching, setLaunching] = useState(false)
  const launch = async (accountId: string) => {
    setLaunching(true)
    try {
      await requireAccountChoice(target)
      await callRuntimeRpc(target, 'agent.launch', {
        operationId: createAgentSessionOperationId(),
        agent: 'claude',
        surface: 'terminal',
        claudeAccountId: accountId,
        target: { kind: 'existing', worktree: `id:${worktreeId}` },
        placement: { groupId },
        presentation: 'focused',
        launchSource: 'tab_bar_quick_launch'
      })
    } catch {
      toast.error(
        t(
          'accounts.session.terminalFailed',
          'Could not start Claude on this account. Check its sign-in and update Orca on the host.'
        )
      )
    }
    setLaunching(false)
  }
  return accounts.length ? (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger disabled={disabled || launching}>
        <ClaudeAccountMarker label={TUI_AGENT_DISPLAY_NAMES.claude} />
        {t('accounts.session.newTerminal', 'Claude terminal on account')}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        {accounts.map((account, index) => (
          <DropdownMenuItem
            key={account.id}
            disabled={
              launching ||
              account.needsSignIn ||
              !!account.mismatchedLogin ||
              account.runsOnSystemDefault
            }
            onSelect={() => void launch(account.id)}
          >
            <ClaudeAccountMarker number={index + 1} label={account.displayName ?? account.email} />
            <span>{account.displayName ?? account.email}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  ) : null
}

export function ClaudeTerminalAccountIcon({ paneKey }: { paneKey: string }) {
  const accountId = useAppStoreEntry(
    'agentLaunchConfigByPaneKey',
    paneKey,
    (entry) => entry?.launchConfig.agentEnv[CLAUDE_SESSION_ACCOUNT_ID_ENV]
  )
  const pane = parsePaneKey(paneKey)
  const ptyId = useAppStoreEntry('terminalLayoutsByTabId', pane?.tabId ?? null, (layout) =>
    pane ? layout?.ptyIdsByLeafId?.[pane.leafId] : undefined
  )
  const target = useMemo<RuntimeClientTarget | null>(() => {
    if (!ptyId) {
      return null
    }
    return isRemoteRuntimePtyId(ptyId)
      ? (getRemoteRuntimePtyOwner(ptyId)?.target ?? null)
      : { kind: 'local' }
  }, [ptyId])
  return accountId && target ? (
    <AccountIcon target={target} accountId={accountId} />
  ) : (
    <ClaudeAccountMarker label={TUI_AGENT_DISPLAY_NAMES.claude} />
  )
}

function AccountIcon({ target, accountId }: { target: RuntimeClientTarget; accountId: string }) {
  const accounts = useAccounts(target)
  const index = accounts.findIndex((account) => account.id === accountId)
  const account = accounts[index]
  return (
    <ClaudeAccountMarker
      number={account ? index + 1 : undefined}
      label={account ? (account.displayName ?? account.email) : TUI_AGENT_DISPLAY_NAMES.claude}
    />
  )
}
