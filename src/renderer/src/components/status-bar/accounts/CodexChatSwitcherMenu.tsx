import { useCallback, useEffect, useRef, useState } from 'react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '@/store/index'
import { AccountSwitchList } from './AccountSwitchList'
import { AccountSwitchRowItem } from './AccountSwitchRowItem'
import { AccountUsageGauge } from './AccountUsageGauge'
import { ProviderAccountChatButton } from './ProviderAccountChatButton'
import { buildCodexStatusSwitchGroups, scopeCodexAuthFailure } from './status-bar-codex-accounts'
import { InlineUsageSignInAction, InlineUsageSkeleton } from '../usage/InlineProviderUsage'
import { getCodexAccountRosterSyncKey } from './provider-account-sync-key'
import { useStatusBarMenuFocusHandoff } from '../usage/ProviderDetailsMenu'
import type { CodexChatAccounts } from '../../../../../shared/agent-accounts/codex/codex-chat-account'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../../../shared/agent-accounts/host-system-default-usage'
import { isCodexUsageSignInRequired } from '../../../../../shared/agent-accounts/codex/codex-auth-errors'

const LOCAL = { kind: 'local' } as const
const HOST = { runtime: 'host', wslDistro: null } as const

export function CodexChatSwitcherMenu({
  sessionId,
  turnItemId,
  disabled
}: {
  sessionId: string
  turnItemId: string | null
  disabled: boolean
}): React.JSX.Element {
  const [roster, setRoster] = useState<CodexChatAccounts>()
  const [open, setOpen] = useState(false)
  const [switching, setSwitching] = useState(false)
  const [signingIn, setSigningIn] = useState<string | null>(null)
  const refreshUsage = useAppStore((state) => state.fetchInactiveCodexAccountUsage)
  const rosterKey = useAppStore((state) => getCodexAccountRosterSyncKey(state.settings))
  const focus = useStatusBarMenuFocusHandoff()
  const loadGeneration = useRef(0)
  const checkedHistoryKey = useRef<string | undefined>(undefined)
  const load = useCallback(
    async (checkSystemHistory = false, signal?: AbortSignal) => {
      const generation = ++loadGeneration.current
      const result = await callRuntimeRpc<CodexChatAccounts>(LOCAL, 'accounts.listForChat', {
        sessionId,
        ...(checkSystemHistory ? { checkSystemHistory } : {})
      }).catch(() => undefined)
      if (result && generation === loadGeneration.current && !signal?.aborted) {
        setRoster((current) =>
          !checkSystemHistory && current?.systemHistoryBlocked
            ? { ...result, systemHistoryBlocked: current.systemHistoryBlocked }
            : result
        )
      }
    },
    [sessionId]
  )

  useEffect(() => {
    const controller = new AbortController()
    void load(false, controller.signal)
    return () => controller.abort()
  }, [load, rosterKey])

  const add =
    roster !== undefined &&
    roster.accounts.accounts.length +
      Number(
        Boolean(roster.accounts.systemDefault && roster.accounts.systemDefault.authKind !== 'none')
      ) <=
      1
  const busy = switching || signingIn !== null
  const trigger = (
    <ProviderAccountChatButton
      provider="codex"
      target={LOCAL}
      add={add}
      disabled={disabled || busy}
      busy={busy}
    />
  )
  if (add) {
    return trigger
  }

  const select = (id: string | null) => {
    if (!turnItemId) {
      return
    }
    setSwitching(true)
    setOpen(false)
    void callRuntimeRpc(LOCAL, 'accounts.selectForChat', {
      sessionId,
      turnItemId,
      account: id ?? 'system'
    })
      .then(() =>
        setRoster((current) => current && { ...current, chatAccountId: id, followsHost: false })
      )
      // The host writes the failure on the chat's timeline.
      .catch(() => {})
      .finally(() => setSwitching(false))
  }

  const signIn = (id: string) => {
    setSigningIn(id)
    void window.api.codexAccounts
      .reauthenticate({ accountId: id })
      .then(() => refreshUsage(true))
      .catch((error: unknown) => console.error('Failed to sign in to the Codex account:', error))
      .finally(() => setSigningIn(null))
  }

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) {
          focus.reset()
          const historyKey = `${turnItemId}:${rosterKey}`
          const checkSystemHistory = checkedHistoryKey.current !== historyKey
          checkedHistoryKey.current = historyKey
          void load(checkSystemHistory)
          void refreshUsage(true)
        }
      }}
      modal={false}
    >
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="start"
        sideOffset={8}
        className="w-72 max-w-[calc(100vw-1rem)]"
        onPointerDownOutside={focus.onPointerDownOutside}
        onCloseAutoFocus={focus.onCloseAutoFocus}
      >
        {open && roster ? (
          <CodexChatAccountRows
            roster={roster}
            busy={busy}
            signingIn={signingIn}
            select={select}
            signIn={signIn}
          />
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function CodexChatAccountRows({
  roster,
  busy,
  signingIn,
  select,
  signIn
}: {
  roster: CodexChatAccounts
  busy: boolean
  signingIn: string | null
  select: (id: string | null) => void
  signIn: (id: string) => void
}): React.JSX.Element {
  const activeUsage = useAppStore((state) =>
    state.rateLimits.codexTarget.runtime === 'host' ? state.rateLimits.codex : null
  )
  const inactiveUsage = useAppStore((state) => state.rateLimits.inactiveCodexAccounts)
  const group = buildCodexStatusSwitchGroups(roster.accounts, HOST)[0]
  return (
    <AccountSwitchList>
      {group?.targets.map((account) => {
        const id = account.id
        const inactive = inactiveUsage.find(
          (usage) => usage.accountId === (id ?? HOST_SYSTEM_DEFAULT_USAGE_IDS.codex)
        )
        const limits = account.active
          ? activeUsage && scopeCodexAuthFailure(activeUsage, id)
          : inactive?.rateLimits
        const signedOut =
          id === null
            ? roster.accounts.systemDefault?.authKind === 'none'
            : Boolean(limits && isCodexUsageSignInRequired(limits))
        const fetching = inactive?.isFetching ?? false
        const current = id === roster.chatAccountId
        const blocked = id === null ? roster.systemHistoryBlocked : undefined
        return (
          <AccountSwitchRowItem
            key={id ?? 'system'}
            label={account.name}
            detail={account.detail}
            active={current}
            disabled={!blocked && (busy || current || signedOut)}
            unavailableReason={blocked}
            aria-disabled={blocked ? true : undefined}
            onSelect={(event) => {
              if (blocked) {
                event.preventDefault()
                return
              }
              select(id)
            }}
            action={
              id !== null && signedOut ? (
                <InlineUsageSignInAction
                  accountLabel={account.label}
                  isSigningIn={signingIn === id}
                  disabled={busy}
                  onSignIn={() => signIn(id)}
                />
              ) : undefined
            }
          >
            {signedOut ? null : limits ? (
              <AccountUsageGauge limits={limits} isFetching={fetching} />
            ) : fetching ? (
              <InlineUsageSkeleton />
            ) : null}
          </AccountSwitchRowItem>
        )
      })}
    </AccountSwitchList>
  )
}
