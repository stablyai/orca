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
import {
  InlineUsageSignInAction,
  InlineUsageSkeleton,
  isUnavailableInactiveUsage
} from '../usage/InlineProviderUsage'
import { useStatusBarMenuFocusHandoff } from '../usage/ProviderDetailsMenu'
import type { CodexChatAccounts } from '../../../../../shared/agent-accounts/codex/codex-chat-account'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../../../shared/agent-accounts/host-system-default-usage'
import { isCodexUsageSignInRequired } from '../../../../../shared/agent-accounts/codex/codex-auth-errors'

const LOCAL = { kind: 'local' } as const
const HOST = { runtime: 'host', wslDistro: null } as const

export function CodexChatSwitcherMenu({
  sessionId,
  turnItemId
}: {
  sessionId: string
  turnItemId: string
}): React.JSX.Element | null {
  const [roster, setRoster] = useState<CodexChatAccounts | null>()
  const [open, setOpen] = useState(false)
  const [switching, setSwitching] = useState(false)
  const [signingIn, setSigningIn] = useState<string | null>(null)
  const refreshUsage = useAppStore((state) => state.fetchInactiveCodexAccountUsage)
  const activeUsage = useAppStore((state) =>
    state.rateLimits.codexTarget.runtime === 'host' ? state.rateLimits.codex : null
  )
  const inactiveUsage = useAppStore((state) => state.rateLimits.inactiveCodexAccounts)
  const focus = useStatusBarMenuFocusHandoff()
  const mounted = useRef(false)
  const load = useCallback(async () => {
    const result = await callRuntimeRpc<CodexChatAccounts>(LOCAL, 'accounts.listForChat', {
      sessionId,
      turnItemId
    }).catch(() => null)
    if (mounted.current) {
      setRoster(result)
    }
  }, [sessionId, turnItemId])

  useEffect(() => {
    mounted.current = true
    void load()
    return () => {
      mounted.current = false
    }
  }, [load])

  if (roster === null) {
    return null
  }
  const group = roster && buildCodexStatusSwitchGroups(roster.accounts, HOST)[0]
  const rows = (group?.targets ?? []).map((account) => {
    const inactive = inactiveUsage.find(
      (usage) => usage.accountId === (account.id ?? HOST_SYSTEM_DEFAULT_USAGE_IDS.codex)
    )
    const limits = account.active
      ? activeUsage && scopeCodexAuthFailure(activeUsage, account.id)
      : inactive?.rateLimits
    const signedOut =
      account.id === null
        ? roster?.accounts.systemDefault?.authKind === 'none'
        : (limits && isCodexUsageSignInRequired(limits)) || isUnavailableInactiveUsage(limits)
    return { account, limits, signedOut, fetching: inactive?.isFetching ?? false }
  })
  const add =
    roster !== undefined &&
    roster.accounts.accounts.length + Number(roster.accounts.systemDefault?.authKind !== 'none') <=
      1
  const busy = switching || signingIn !== null
  const trigger = (
    <ProviderAccountChatButton
      provider="codex"
      target={LOCAL}
      add={add}
      disabled={roster === undefined || busy}
      busy={roster === undefined || busy}
    />
  )
  if (add || !roster) {
    return trigger
  }

  const select = async (id: string | null) => {
    setSwitching(true)
    setOpen(false)
    try {
      await callRuntimeRpc(LOCAL, 'accounts.selectForChat', {
        sessionId,
        turnItemId,
        account: id ?? 'system'
      })
    } catch {
      // The host writes the failure on the chat's timeline.
    } finally {
      setSwitching(false)
    }
  }

  const signIn = async (id: string) => {
    setSigningIn(id)
    try {
      await window.api.codexAccounts.reauthenticate({ accountId: id })
      await Promise.all([load(), refreshUsage()])
    } catch (error) {
      console.error('Failed to sign in to the Codex account:', error)
    } finally {
      setSigningIn(null)
    }
  }

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) {
          focus.reset()
          void load()
          void refreshUsage()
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
        <AccountSwitchList>
          {rows.map(({ account, limits, signedOut, fetching }) => {
            const id = account.id
            const current = id === roster.chatAccountId
            const blocked = id === null ? roster.systemHistoryBlocked : undefined
            return (
              <AccountSwitchRowItem
                key={id ?? 'system'}
                label={account.name}
                detail={account.detail}
                active={current}
                disabled={busy || current || Boolean(signedOut || blocked)}
                unavailableReason={blocked}
                onSelect={() => void select(id)}
                action={
                  id !== null && signedOut ? (
                    <InlineUsageSignInAction
                      accountLabel={account.label}
                      isSigningIn={signingIn === id}
                      disabled={busy}
                      onSignIn={() => void signIn(id)}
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
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
