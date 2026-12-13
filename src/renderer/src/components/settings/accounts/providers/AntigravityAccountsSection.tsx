import { hostRpcErrorText } from '@/lib/host-copy/host-copy-text'
import { runWithFinally } from '@/lib/run-with-finally'
import { useContext, useEffect, useRef, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import {
  callAntigravityAccounts,
  reorderAntigravityAccounts,
  selectAntigravityAccount
} from '@/runtime/provider-accounts/sign-in/runtime-antigravity-accounts-client'
import { useDetectedAgents } from '@/lib/agent-session/launch/inventory/useDetectedAgents'
import { useRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/use-runtime-environment-capability'
import { ANTIGRAVITY_ACCOUNT_ORDER_RUNTIME_CAPABILITY } from '../../../../../../shared/remote-runtime/protocol/account-runtime-capabilities'
import {
  handleRunningAntigravityTerminalsAfterSelect,
  readAntigravityRunningSessionsPolicy
} from '@/lib/provider-accounts/antigravity-account-switch-sessions'
import { AccountProvider, ProviderDirectory, useAccountFilter } from '../account-provider'
import type {
  AntigravityAccountUsage,
  ProviderRateLimits
} from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getOptionalEmailAccountPrimaryLabel } from '../../../../../../shared/agent-accounts/managed-account-display-names'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  AntigravityAccountSummary,
  AntigravityAccountTarget
} from '../../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import { antigravityAddDisabledReason } from './antigravity-add-disabled-reason'
import { AddAccountDropdown } from '../add-account-dropdown'
import { DropdownMenuItem } from '../../../ui/dropdown-menu'
import { Button } from '../../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../ui/tooltip'
import { clearAntigravityChatSignInError } from '@/runtime/provider-accounts/sign-in/antigravity-chat-sign-in-status'
import { AntigravityChatAuthRows } from '../../../provider-accounts/AntigravityChatAuthRows'
import { useAntigravityChatSignInControls } from '../../../provider-accounts/use-antigravity-chat-sign-in'
import { ChatUnavailableOnWindowsNote } from '../../../agent/launch-settings/AgentChatChoiceControls'
import { structuredChatUnavailableOnPlatform } from '../../../../../../shared/agent-session/capabilities/structured-chat-platform-support'
import { useOnLaterChange } from './use-on-later-change'
import { useAntigravityAccountRun } from './use-antigravity-account-run'
import {
  announceAntigravityAccountSwitch,
  announceAntigravityAccountSwitchFailure
} from '@/lib/provider-accounts/antigravity-account-switch-toasts'
import { useAgyAccountList } from '@/runtime/provider-accounts/sign-in/agy-account-list-store'
import { ACCOUNTS_SECTION_IDS } from '../accounts-search'
import type { AccountsPanePaused } from '../accounts-pane-types'
import { runAntigravityAccountRename } from './antigravity-account-rename-runner'
import { agyAccountSearchText, agyAccountView } from './antigravity-account-view'
import {
  AntigravityAgyAccountRows,
  type AntigravityAccountAction,
  type AntigravityAccountError
} from './AntigravityAgyAccountRows'
import { AntigravityAgyCliRow } from './AntigravityAgyCliRow'

export function AntigravityAccountsSection({
  owner,
  accountSwitchingEnabled,
  reorderEnabled,
  pausedAccounts,
  target,
  label,
  limits,
  accountUsage,
  ownerPlatform
}: {
  owner: RuntimeClientTarget
  accountSwitchingEnabled: boolean
  reorderEnabled: boolean
  pausedAccounts?: AccountsPanePaused
  target: AntigravityAccountTarget
  label: string
  limits?: ProviderRateLimits | null
  accountUsage?: readonly AntigravityAccountUsage[]
  ownerPlatform?: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const name = t('accounts.antigravity.title', 'Antigravity')
  const { query, match } = useAccountFilter(name)
  const [actionError, setActionError] = useState<AntigravityAccountError | null>(null)
  const [selectingId, setSelectingId] = useState<string | null>(null)
  const [renameTarget, setRenameTarget] = useState<AntigravityAccountSummary | null>(null)
  const [renamingAccountIds, setRenamingAccountIds] = useState<ReadonlySet<string>>(() => new Set())
  const mounted = useRef(true)
  const { busy, run } = useAntigravityAccountRun(perform, mounted)
  const ownerKind = owner.kind
  const environmentId = owner.kind === 'environment' ? owner.environmentId : null
  const windowsHost = ownerPlatform === 'win32' && target.runtime === 'host'
  const runtime = target.runtime
  // Chats run on the host itself, never in a WSL distro.
  const chats = runtime !== 'wsl'
  const {
    state,
    error: listError,
    shown,
    refresh,
    apply,
    captureSequence
  } = useAgyAccountList(owner, target, {
    follow: true,
    quiet: false,
    onLoginChange: () => {
      setActionError(null)
      // The sign-in store follows the host's agy, which a WSL distro's login doesn't change.
      if (chats) {
        clearAntigravityChatSignInError(owner)
      }
    }
  })
  const error: AntigravityAccountError | null =
    actionError ?? (listError ? { message: listError, accountId: null } : null)
  const remoteCanReorder = useRuntimeEnvironmentCapability(
    reorderEnabled && state && state.accounts.length > 1 ? environmentId : null,
    ANTIGRAVITY_ACCOUNT_ORDER_RUNTIME_CAPABILITY
  )
  const chatsHere = chats && !structuredChatUnavailableOnPlatform('antigravity', ownerPlatform)
  // The host finds agy as its chats do; an older host doesn't say, so its agent list answers.
  const hostSays = state === null || state.agyInstalled !== undefined
  const agents = useDetectedAgents(
    !chats || hostSays
      ? undefined
      : environmentId
        ? { kind: 'runtime', environmentId }
        : { kind: 'local' },
    'all'
  )
  // The user installs agy; signing it in runs it, so that waits until the host finds it.
  const agyInstalled = !chats
    ? null
    : hostSays
      ? (state?.agyInstalled ?? null)
      : (agents.detectedIds?.includes('antigravity') ?? null)
  const signIn = useAntigravityChatSignInControls({
    owner,
    label,
    disabled: !chatsHere || agyInstalled !== true
  })
  const directory = useContext(ProviderDirectory)
  const signInControls = chatsHere && agyInstalled === true ? signIn : undefined

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const handleRename = (account: AntigravityAccountSummary, displayName: string): void => {
    void runAntigravityAccountRename({
      owner,
      target,
      hostLabel: label,
      accountId: account.id,
      displayName,
      mounted,
      setRenamingAccountIds
    })
  }

  /** `keepShown`: a background re-read, which leaves an error on screen. */
  async function perform(
    action: AntigravityAccountAction | 'Reorder',
    argument: string | readonly string[] | undefined,
    keepShown: boolean
  ) {
    const accountId = typeof argument === 'string' ? argument : undefined
    if (!keepShown) {
      setActionError(null)
    }
    return runWithFinally(
      async () => {
        try {
          if (action === 'List') {
            await refresh({ fresh: true, quiet: keepShown })
            return
          }
          const startedAt = captureSequence()
          if (action === 'Select' && accountId) {
            setSelectingId(accountId)
            const previous = state
            const next = await selectAntigravityAccount(
              owner,
              target,
              accountId,
              readAntigravityRunningSessionsPolicy()
            )
            apply(next, startedAt)
            if (
              handleRunningAntigravityTerminalsAfterSelect({
                owner,
                target,
                previous,
                next,
                accountId
              }) !== 'handled'
            ) {
              announceAntigravityAccountSwitch(next, accountId, target.runtime === 'host')
            }
            return
          }
          const next =
            action === 'Reorder'
              ? await reorderAntigravityAccounts(
                  owner,
                  target,
                  typeof argument === 'object' ? argument : []
                )
              : await callAntigravityAccounts(owner, target, action, accountId)
          apply(next, startedAt)
        } catch (cause) {
          if (action === 'Select') {
            announceAntigravityAccountSwitchFailure(cause)
          }
          if (
            action === 'Select' ||
            action === 'Remove' ||
            action === 'AddCurrent' ||
            action === 'Reorder'
          ) {
            await refresh({ fresh: true, quiet: true })
          }
          // A background re-read fails quietly, and a failed switch says why in its toast.
          if (mounted.current && !keepShown && action !== 'Select') {
            setActionError({
              message:
                cause instanceof Error
                  ? hostRpcErrorText(cause, t)
                  : 'Antigravity account action failed.',
              accountId: accountId ?? null
            })
          }
        }
      },
      () => {
        if (action === 'Select' && mounted.current) {
          setSelectingId(null)
        }
      }
    )
  }

  // A pick moves new chats between agy's own home and Orca's, which the description follows.
  const reread = () => void run('List', undefined, true)
  // Every sign-in that ends changes what the rows show: agy's new login, or, when cancelled or
  // failed, its current one saved before the sign-in began. 'idle' once the status is read is a
  // first value, so the first sign-in after mount re-reads too.
  const flow = signIn.flow
  const flowEnded = flow !== null && !signIn.signingIn
  const endedFlow = !signIn.known
    ? null
    : flowEnded
      ? `${flow.flowId ?? 'another client'}:${flow.phase}`
      : 'idle'
  // A sign-in signs in the host's agy, not a WSL distro's; a hidden window reads once shown again.
  useOnLaterChange(chats && shown ? endedFlow : null, reread)
  useOnLaterChange(accountSwitchingEnabled ? 'on' : 'off', reread)
  const description = windowsHost
    ? t(
        'accounts.antigravity.descriptionWindows',
        "Chats and agy in the terminal share agy's Google accounts. Switching applies to the host default agy credential. Chats can sign in with a Gemini API key or gcloud instead."
      )
    : chats
      ? t(
          'accounts.antigravity.description',
          "Chats and agy in the terminal share agy's Google accounts. Chats can sign in with a Gemini API key or gcloud instead."
        )
      : t(
          'accounts.antigravity.terminalDescription',
          "Uses agy's own saved accounts. Switching applies to new agy sessions."
        )

  const view = agyAccountView(state, limits, accountUsage)
  const login = state?.currentAccount
  const unsaved = login && !login.unread && !state?.activeAccountId
  const fallback = t('accounts.antigravity.saved', 'Saved Google account')
  const showSetup = !query || match('agy')
  const showCurrent = showSetup || Boolean(unsaved && match(login.email, login.subject))
  const matches =
    showCurrent || state?.accounts.some((account) => match(agyAccountSearchText(account, fallback)))
  const expired = !view.launchesUse && view.currentExpiredAt !== undefined
  const launch = view.launchAccount
  const current = state?.agyAdcAuth
    ? t('accounts.antigravity.adcTitle', 'gcloud credentials')
    : expired
      ? t('accounts.antigravity.expired', 'Expired')
      : launch
        ? getOptionalEmailAccountPrimaryLabel(launch, fallback)
        : (login?.email ?? undefined)
  const count = state ? state.accounts.length + (unsaved ? 1 : 0) : undefined

  return (
    <AccountProvider
      id={ACCOUNTS_SECTION_IDS.antigravity}
      title={
        <span className="flex items-center gap-2">
          <AgentIcon agent="antigravity" size={16} />
          {name}
        </span>
      }
      name={name}
      count={count}
      headerAction={
        <AddAccountDropdown
          provider={name}
          disabledReason={antigravityAddDisabledReason(t, {
            chats,
            chatsHere,
            state,
            listFailed: Boolean(listError),
            agyInstalled,
            expired: view.currentExpiredAt !== undefined,
            busy,
            signIn
          })}
        >
          <DropdownMenuItem
            onSelect={() => {
              directory?.reveal(ACCOUNTS_SECTION_IDS.antigravity)
              if (state?.currentAccount) {
                signIn.addAccount()
              } else {
                signIn.start()
              }
            }}
          >
            {t('accounts.antigravity.signInGoogle', 'Sign in with Google')}
          </DropdownMenuItem>
        </AddAccountDropdown>
      }
      current={current}
      configured={Boolean(count || login || state?.agyAdcAuth || signIn.signingIn)}
      limits={launch && !expired && !state?.agyAdcAuth ? view.readings.get(launch.id) : undefined}
      matches={Boolean(matches)}
      description={showSetup && description}
      action={
        showSetup && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={t('accounts.antigravity.refresh', 'Refresh accounts')}
                disabled={busy}
                onClick={() => void run('List')}
              >
                {busy ? (
                  <Loader2 className="animate-spin text-muted-foreground" />
                ) : (
                  <RefreshCw className="text-muted-foreground" />
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {t('accounts.antigravity.refresh', 'Refresh accounts')}
            </TooltipContent>
          </Tooltip>
        )
      }
    >
      <AntigravityAgyAccountRows
        state={state}
        view={view}
        showCurrent={showCurrent}
        selectingId={selectingId}
        showSetup={showSetup}
        error={error}
        busy={busy}
        windowsHost={windowsHost}
        run={(action, accountId) => void run(action, accountId)}
        reorder={
          reorderEnabled && (ownerKind === 'local' || remoteCanReorder)
            ? (ids) => void run('Reorder', ids)
            : undefined
        }
        rename={{
          editingId: renameTarget?.id ?? null,
          pendingIds: renamingAccountIds,
          start: setRenameTarget,
          save: (account, displayName) => {
            setRenameTarget((current) => (current?.id === account.id ? null : current))
            handleRename(account, displayName)
          },
          cancel: (account) =>
            setRenameTarget((current) => (current?.id === account.id ? null : current))
        }}
        pause={chats ? pausedAccounts : undefined}
        {...(signInControls ? { signIn: signInControls } : {})}
      />
      {chatsHere ? (
        <div hidden={!showSetup}>
          <AntigravityChatAuthRows owner={owner} onSaved={reread} />
        </div>
      ) : null}
      {chats && showSetup ? (
        <AntigravityAgyCliRow
          owner={owner}
          installed={agyInstalled}
          checking={busy || agents.isRefreshing}
          onCheckAgain={() => {
            // An older host answers from its agent list, which a re-list alone doesn't refresh.
            if (!hostSays) {
              void agents.refresh()
            }
            void run('List')
          }}
        />
      ) : null}
      {chats && !chatsHere && showSetup ? <ChatUnavailableOnWindowsNote label={name} /> : null}
    </AccountProvider>
  )
}
