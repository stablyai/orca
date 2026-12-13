import { useRef, useState } from 'react'
import { Check } from 'lucide-react'
import { toast } from 'sonner'
import type { CodexRateLimitAccountsState } from '../../../../../shared/agent-accounts/managed-account-types'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { isKeyboardOrVirtualFocus } from '@/lib/keyboard/keyboard-input-modality'
import { selectCodexProviderAccount } from '@/runtime/provider-accounts/observations/runtime-provider-account-selection'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { ProviderAccountChatButton, type ChatAccountAction } from './ProviderAccountChatButton'
import { buildCodexStatusSwitchGroups, getCodexStatusActiveId } from './status-bar-codex-accounts'
import { updateCodexRestartNotices } from './codex-selection-restart-notices'

const HOST = { runtime: 'host', wslDistro: null } as const

function hostAccountKey(): string {
  const { settings } = useAppStore.getState()
  return JSON.stringify([
    settings?.activeCodexManagedAccountIdsByRuntime?.host ??
      settings?.activeCodexManagedAccountId ??
      null,
    settings?.codexManagedAccounts
      .filter((account) => account.managedHomeRuntime !== 'wsl')
      .map(({ id, updatedAt }) => [id, updatedAt])
  ])
}

async function commitCodexAccount(
  chatAction: ChatAccountAction,
  roster: CodexRateLimitAccountsState,
  accountId: string | null,
  syncKey: string,
  t: ReturnType<typeof useTranslate>
): Promise<void> {
  const owner = chatAction.target
  try {
    if (!(await chatAction.canSwitch()) || syncKey !== hostAccountKey()) {
      toast.error(
        t(
          'components.native-chat.usageLimitActions.codexChanged',
          'Chat or accounts changed. Reopen the account menu.'
        )
      )
      return
    }
    const next = await selectCodexProviderAccount(owner, { ...HOST, accountId })
    if (getCodexStatusActiveId(next, HOST) !== accountId) {
      throw new Error('Codex selection did not match the requested account')
    }
    const results = await Promise.allSettled([
      updateCodexRestartNotices(owner, HOST, roster, next, accountId),
      appStoreActions.fetchSettings({ throwOnError: true })
    ])
    if (results.some((result) => result.status === 'rejected')) {
      toast.error(
        t(
          'components.native-chat.usageLimitActions.codexRefreshFailed',
          'Account switched. Couldn’t refresh account details or restart notices.'
        )
      )
    }
  } catch {
    toast.error(
      t(
        'components.native-chat.usageLimitActions.codexSwitchFailed',
        'Couldn’t switch Codex accounts.'
      )
    )
  }
}

export function CodexChatSwitcherMenu({
  chatAction,
  disabled,
  closing,
  portalOwnerId,
  onPending
}: {
  chatAction: ChatAccountAction
  disabled: boolean
  closing: boolean
  portalOwnerId?: string
  onPending: (pending: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [roster, setRoster] = useState<CodexRateLimitAccountsState | null>(null)
  const pending = useRef(false)
  const request = useRef(0)
  const owner = chatAction.target
  const syncKey = useRef('')
  const show = (next: boolean) => {
    const ticket = ++request.current
    setOpen(next)
    if (!next || owner.kind !== 'local') {
      return
    }
    setRoster(null)
    syncKey.current = hostAccountKey()
    void window.api.codexAccounts.list().then(
      (state) => {
        if (ticket === request.current) {
          setRoster(state)
        }
      },
      () => {
        if (ticket !== request.current) {
          return
        }
        setOpen(false)
        toast.error(
          t(
            'components.native-chat.usageLimitActions.codexLoadFailed',
            'Couldn’t load Codex accounts.'
          )
        )
      }
    )
  }
  const select = (accountId: string | null) => {
    if (!roster || disabled || closing || pending.current || owner.kind !== 'local') {
      return
    }
    pending.current = true
    onPending(true)
    void commitCodexAccount(chatAction, roster, accountId, syncKey.current, t).finally(() => {
      pending.current = false
      onPending(false)
    })
  }
  const expanded = open && !closing && !disabled
  const rows =
    expanded && roster
      ? buildCodexStatusSwitchGroups(roster, HOST).find(
          (group) => group.runtimeTarget.runtime === 'host'
        )?.targets
      : undefined
  return (
    <DropdownMenu open={expanded} onOpenChange={show} modal={false}>
      <DropdownMenuTrigger asChild>
        <ProviderAccountChatButton provider="codex" target={owner} disabled={disabled || closing} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="end"
        className="w-64 max-w-[calc(100vw-1rem)]"
        data-usage-limit-portal={portalOwnerId ?? ''}
        onCloseAutoFocus={(event) => {
          if (closing || !isKeyboardOrVirtualFocus()) {
            event.preventDefault()
          }
        }}
      >
        <DropdownMenuLabel>
          {t(
            'components.native-chat.usageLimitActions.codexScope',
            'Changes the active Codex account'
          )}
        </DropdownMenuLabel>
        <div
          className="max-h-[min(280px,50vh)] overflow-y-auto scrollbar-sleek"
          aria-busy={!roster}
        >
          {rows?.map((row) => (
            <DropdownMenuItem
              key={row.id ?? 'system'}
              textValue={row.label}
              title={row.label}
              data-current={row.active}
              onSelect={() => {
                if (!row.active) {
                  void select(row.id)
                }
              }}
            >
              <span className="min-w-0 flex-1 truncate">{row.label}</span>
              {row.active && (
                <Check
                  className="size-3.5 shrink-0"
                  aria-label={t(
                    'components.native-chat.usageLimitActions.activeAccount',
                    'Active account'
                  )}
                />
              )}
            </DropdownMenuItem>
          ))}
        </div>
        {rows?.length === 1 && (
          <DropdownMenuItem
            onSelect={() => {
              appStoreActions.openSettingsTarget({
                pane: 'accounts',
                repoId: null,
                sectionId: 'accounts-codex',
                hostScope: owner,
                intent: 'native-accounts'
              })
              appStoreActions.openSettingsPage()
            }}
          >
            {t('components.native-chat.usageLimitActions.addAccount', 'Add account…')}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
