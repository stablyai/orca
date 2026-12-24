import { useState } from 'react'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { toast } from 'sonner'
import { AgentIcon } from '../agent/icons/AgentIcon'
import { Button } from '../ui/button'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuLabel
} from '../ui/dropdown-menu'
import { Tooltip, TooltipTrigger, TooltipContent } from '../ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { ClaudeSessionAccountSnapshot } from '../../../../shared/agent-session/lifecycle/accounts/claude-session-account'
import { useClaudeSessionAccount } from './claude-session-account'

export function ClaudeAccountMarker({ number, label }: { number?: number; label: string }) {
  return (
    <span
      className="inline-flex shrink-0 items-center gap-0.5"
      title={label}
      aria-label={label}
      role="img"
    >
      <AgentIcon agent="claude" size={12} />
      {number !== undefined && <span className="text-3xs font-medium tabular-nums">{number}</span>}
    </span>
  )
}

export function ClaudeSessionAccountIcon({
  target,
  sessionId
}: {
  target: RuntimeClientTarget
  sessionId: string
}) {
  const { account } = useClaudeSessionAccount(target, sessionId)
  const row = account?.accounts.find((row) => row.id === account.accountId)
  return (
    <ClaudeAccountMarker
      number={row?.number}
      label={row?.label ?? TUI_AGENT_DISPLAY_NAMES.claude}
    />
  )
}

export function ClaudeSessionAccountPicker({
  target,
  sessionId
}: {
  target: RuntimeClientTarget
  sessionId: string
}) {
  const { account, choose, refresh } = useClaudeSessionAccount(target, sessionId)
  return account ? (
    <ClaudeSessionAccountControl account={account} choose={choose} refresh={refresh} />
  ) : null
}

export function ClaudeSessionAccountControl({
  account,
  choose,
  refresh
}: {
  account: ClaudeSessionAccountSnapshot
  choose: (account: { accountId: string | null } | null) => Promise<void>
  refresh?: () => Promise<void>
}) {
  const t = useTranslate()
  const [saving, setSaving] = useState(false)
  const row = account.accounts.find((row) => row.id === account.accountId)
  const label =
    row?.label ??
    (account.accountId === null
      ? t('accounts.session.system', 'System default')
      : t('accounts.session.unknown', 'Account unknown'))
  const marker = row ? `${TUI_AGENT_DISPLAY_NAMES.claude} ${row.number}` : label
  const select = async (value: string) => {
    setSaving(true)
    try {
      await choose(
        value === 'default' ? null : { accountId: value === 'system' ? null : value.slice(8) }
      )
    } catch {
      toast.error(
        t(
          'accounts.session.failed',
          'Could not choose this account. The session may have started, or the account is unavailable.'
        )
      )
    }
    setSaving(false)
  }
  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) {
          void refresh?.()
        }
      }}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="xs"
              disabled={saving}
              aria-label={t('accounts.session.choose', 'Claude account: {{account}}', {
                account: label
              })}
            >
              <ClaudeAccountMarker label={label} />
              <span className="text-2xs">
                {account.pinned
                  ? marker
                  : t('accounts.session.defaultAccount', 'Default: {{account}}', {
                      account: marker
                    })}
              </span>
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="start">
        {!account.canChoose ? (
          <DropdownMenuLabel>
            {account.pinned
              ? t('accounts.session.kept', 'Account stays with this session')
              : t('accounts.session.followDefault', 'Follow host default')}
          </DropdownMenuLabel>
        ) : null}
        <DropdownMenuRadioGroup
          value={
            !account.pinned
              ? 'default'
              : account.accountId === null
                ? 'system'
                : `account:${account.accountId}`
          }
          onValueChange={(value) => void select(value)}
        >
          <DropdownMenuRadioItem value="default" disabled={!account.canChoose || saving}>
            {t('accounts.session.followDefault', 'Follow host default')}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="system" disabled={!account.canChoose || saving}>
            {t('accounts.session.system', 'System default')}
          </DropdownMenuRadioItem>
          {account.accounts.map((row) => (
            <DropdownMenuRadioItem
              key={row.id}
              value={`account:${row.id}`}
              disabled={!account.canChoose || !row.available || saving}
            >
              <ClaudeAccountMarker number={row.number} label={row.label} />
              <span>{row.label}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
