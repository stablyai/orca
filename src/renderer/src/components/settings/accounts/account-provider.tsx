import { createContext, useContext, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, UsersRound } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS } from '#shared/agent-accounts/automatic-switch-providers'
import { cn } from '@/lib/class-names'
import { Collapse } from '../../ui/collapse'
import { Collapsible, CollapsibleTrigger } from '../../ui/collapsible'
import { SettingsGroup, SETTINGS_GROUP_BLEED_CLASS } from '../section-layout/SettingsGroup'
import { useSettingsTargetReveal } from '../section-layout/settings-target-highlight'
import { hasUsageData } from '#shared/agent-usage/display/usage-provider-windows'
import { isConfirmedSignedOut } from '../../status-bar/usage/usage-roster-row-state'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { AccountSignInTransition } from './sign-in/AccountSignInTransition'
import { returnFocusToProvider } from './account-card-focus'
import { AccountUsageSummary } from './account-card-usage'
import type { KnownLimitsProvider } from './account-usage-empty'
import { ProviderName, useAccountFilter } from './account-filter'
import { PROVIDER_ROW_REVEAL_CLASS } from './account-row-reveal'
import { AccountActionPlace, accountActionPlace } from './account-action-telemetry'
import { ProviderRowName, measureProviderActions } from './provider-row-summary'
export { useAccountFilter }

export const ProviderDirectory = createContext<{
  expanded: string | null
  reveal: (id: string | null) => void
  all: boolean
  searchingSettings: boolean
  /** Settings and Add for the providers that have them. */
  settings: (id: string) => ReactNode
  add: (id: string) => ReactNode
  /** Starts the sign-in that + starts, for a row that offers it. */
  signInNew: (provider: 'claude' | 'codex') => { start: () => void; disabled: boolean }
  signIn: (id: string) => ReactNode
  revealAddition: (id: string) => void
} | null>(null)

/** Whether a usage read found a login: numbers, or a failure other than finding nobody signed in.
 *  That finding is a settled read too, so its time says nothing. */
export function readingShowsLogin(limits: ProviderRateLimits | null | undefined): boolean {
  if (!limits) {
    return false
  }
  return (
    hasUsageData(limits) ||
    Boolean(limits.apiSpend) ||
    limits.status === 'ok' ||
    limits.status === 'error' ||
    // Turned off or skipped usage is unavailable without a reason.
    (limits.status === 'unavailable' && Boolean(limits.error) && !isConfirmedSignedOut(limits))
  )
}

/** What a closed row shows of its account: usage or its empty meters, and a name for wide rows only. */
function closedRowDisplay({
  open,
  signInAgain,
  limits,
  unreadProvider,
  namesNoAccount
}: {
  open: boolean
  signInAgain: boolean
  limits: ProviderRateLimits | null | undefined
  unreadProvider: KnownLimitsProvider | undefined
  namesNoAccount: boolean
}): { usage: boolean; wideOnly: boolean } {
  // A usage read found nobody signed in, as in WSL, where only that read can tell.
  const signedOut = !signInAgain && Boolean(limits && isConfirmedSignedOut(limits))
  return {
    usage: !open && !signInAgain && Boolean(limits || unreadProvider),
    wideOnly: namesNoAccount || signedOut
  }
}

/** The narrowest rows give the buttons a line under the name; they stay in view there, so it is never blank.
 *  The row's own button reaches down behind that line, and a sign-in button comes first on it. */
const PROVIDER_ACTIONS_OWN_LINE_CLASS =
  '@max-[340px]/providers:[--own-line:1] @max-[340px]/providers:pointer-events-none @max-[340px]/providers:inset-x-0 @max-[340px]/providers:top-auto @max-[340px]/providers:bottom-0 @max-[340px]/providers:h-auto @max-[340px]/providers:[&_button]:pointer-events-auto @max-[340px]/providers:[&>div>*]:order-first @max-[340px]/providers:has-[>span:not(:empty)]:min-h-8 @max-[340px]/providers:has-[>span:not(:empty)]:pb-2 @max-[340px]/providers:[&>span]:pointer-events-auto! @max-[340px]/providers:[&>span]:opacity-100!'

/** "Sign in again" is a long word in many languages, so its line comes sooner. */
const PROVIDER_SIGN_IN_OWN_LINE_CLASS =
  '@max-[460px]/providers:[--own-line:1] @max-[460px]/providers:pointer-events-none @max-[460px]/providers:inset-x-0 @max-[460px]/providers:top-auto @max-[460px]/providers:bottom-0 @max-[460px]/providers:h-auto @max-[460px]/providers:[&_button]:pointer-events-auto @max-[460px]/providers:[&>div>*]:order-first @max-[460px]/providers:flex-wrap @max-[460px]/providers:pb-2 @max-[460px]/providers:[&>span]:pointer-events-auto! @max-[460px]/providers:[&>span]:opacity-100!'

export function AccountProvider({
  id,
  name,
  title,
  current,
  currentHint,
  count,
  matchedCount,
  limits,
  unreadProvider,
  usageOnly = false,
  configured = !usageOnly,
  matches,
  description,
  action,
  refreshAction,
  headerAction,
  signInAgain,
  shortSignIn = false,
  signIn,
  finishingSignIn,
  children
}: {
  id: string
  name: string
  title: ReactNode
  current?: string | null
  /** What the account in use is, in its tooltip on the closed row. */
  currentHint?: string
  count?: number
  matchedCount?: number
  limits?: ProviderRateLimits | null
  /** Set while a signed-in account is in use: whose empty meters the closed row shows without `limits`. */
  unreadProvider?: KnownLimitsProvider
  usageOnly?: boolean
  configured?: boolean
  matches?: boolean
  description?: ReactNode
  action?: ReactNode
  refreshAction?: ReactNode
  headerAction?: ReactNode
  /** "Sign in again" for the account in use; the closed row shows it where usage would be. */
  signInAgain?: ReactNode
  /** It only says "Sign in", so it needs no line of its own. */
  shortSignIn?: boolean
  signIn?: ReactNode
  finishingSignIn?: ReactNode
  children: ReactNode
}): React.JSX.Element {
  const directory = useContext(ProviderDirectory)
  const { query, match } = useAccountFilter(name)
  const reveal = useSettingsTargetReveal<HTMLDivElement>(() => directory?.reveal(id))
  const summaryRef = useRef<HTMLSpanElement>(null)
  const [hintShown, setHintShown] = useState(false)
  const t = useTranslate()
  if (!directory) {
    return (
      <SettingsGroup id={id} title={title} description={description} action={action}>
        {signIn}
        {children}
      </SettingsGroup>
    )
  }
  const searching = Boolean(query || directory.searchingSettings)
  const open = searching || directory.expanded === id
  const setup = !configured && !readingShowsLogin(limits)
  const visible = !query || Boolean(matchedCount) || (matches ?? match())
  const listed = !setup || directory.all || open
  const panelId = `${id}-details`
  const summary = usageOnly ? t('accounts.directory.usageOnly', 'Usage only') : current
  const { usage, wideOnly } = closedRowDisplay({
    open,
    signInAgain: Boolean(signInAgain),
    limits,
    unreadProvider,
    namesNoAccount: usageOnly || shortSignIn
  })
  const provider = AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS.find((entry) => id === `accounts-${entry}`)
  const matchCount =
    query && matchedCount !== undefined && count !== undefined ? (
      <span className="inline-flex shrink-0 items-center gap-1 text-xs font-normal text-muted-foreground tabular-nums">
        <UsersRound className="size-3 @max-[250px]/providers:hidden" aria-hidden="true" />
        <span aria-hidden>{`${matchedCount}/${count}`}</span>
        <span role="status" aria-atomic="true" className="sr-only">
          {`${name} · ${t('accounts.search.resultsStatus', '{{value0}} of {{value1}} accounts', { value0: matchedCount, value1: count })}`}
        </span>
      </span>
    ) : null
  const header = (
    <span className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 pb-[var(--provider-actions-line,0px)] @min-[670px]/providers:grid-cols-[minmax(0,1fr)_minmax(12rem,max-content)_1.75rem]">
      <ProviderRowName
        title={title}
        matches={matchCount}
        summary={open ? null : summary}
        wideOnly={wideOnly}
        summaryRef={summaryRef}
        hint={currentHint}
        hintShown={hintShown}
        onHintShownChange={setHintShown}
      />
      {usage && (
        <span className="col-span-2 row-start-2 flex min-w-0 justify-end font-normal text-muted-foreground @max-[340px]/providers:justify-start @min-[670px]/providers:col-span-1 @min-[670px]/providers:col-start-2 @min-[670px]/providers:row-start-1">
          <AccountUsageSummary limits={limits ?? null} provider={unreadProvider} />
        </span>
      )}
      <span className="col-start-2 row-start-1 flex w-7 justify-end justify-self-end pr-1.5 @min-[670px]/providers:col-start-3">
        {!searching && (
          <ChevronDown className="size-4 text-muted-foreground motion-safe:transition-transform motion-safe:duration-200 group-data-[state=open]:rotate-180" />
        )}
      </span>
    </span>
  )
  return (
    <Collapsible
      ref={reveal}
      id={id}
      open={open}
      onOpenChange={(next) => {
        setHintShown(false)
        directory.reveal(next ? id : null)
      }}
      data-provider-result={visible ? '' : undefined}
      data-provider-setup={setup ? '' : undefined}
      hidden={!visible}
      className="scroll-mt-6"
    >
      <Collapse open={listed} keepMounted className="-mx-5">
        <div className="px-5">
          <div className="border-t border-border">
            <div className="group/provider relative">
              {searching ? (
                <h3 className="flex min-h-14 items-center gap-2 py-2">{header}</h3>
              ) : (
                <div className={SETTINGS_GROUP_BLEED_CLASS}>
                  <CollapsibleTrigger
                    variant="full-bleed-row"
                    aria-controls={panelId}
                    aria-description={open ? undefined : currentHint}
                    // The name inside this button can't take focus itself; narrow rows can hide it.
                    onFocus={(event) =>
                      setHintShown(
                        Boolean(currentHint && summaryRef.current?.offsetWidth) &&
                          event.currentTarget.matches(':focus-visible')
                      )
                    }
                    onBlur={() => setHintShown(false)}
                    className="min-h-14"
                  >
                    <span className="flex min-w-0 flex-1 px-5">{header}</span>
                  </CollapsibleTrigger>
                </div>
              )}
              <div
                data-provider-actions
                ref={measureProviderActions}
                className={cn(
                  'absolute right-8 top-3 flex h-8 items-center gap-1 [&>span:empty]:hidden @min-[670px]/providers:top-1/2 @min-[670px]/providers:-translate-y-1/2',
                  usage
                    ? '@min-[670px]/providers:right-65'
                    : !open && signInAgain
                      ? // Past the arrow's column and gap, where usage and an open row's button end.
                        'right-10'
                      : '',
                  PROVIDER_ACTIONS_OWN_LINE_CLASS,
                  !open && signInAgain && !shortSignIn && PROVIDER_SIGN_IN_OWN_LINE_CLASS
                )}
              >
                <span className={PROVIDER_ROW_REVEAL_CLASS}>{refreshAction}</span>
                <span className={PROVIDER_ROW_REVEAL_CLASS}>{directory.settings(id)}</span>
                <span
                  className={cn(
                    PROVIDER_ROW_REVEAL_CLASS,
                    'has-[[data-cancel-sign-in]]:pointer-events-auto! has-[[data-cancel-sign-in]]:opacity-100!',
                    open &&
                      '@min-[596px]/providers:not-has-[[data-add-blocked]]:pointer-events-auto! @min-[596px]/providers:not-has-[[data-add-blocked]]:opacity-100!'
                  )}
                >
                  {headerAction ?? directory.add(id)}
                </span>
                <AccountActionPlace value={accountActionPlace(provider, 'provider_row')}>
                  {!open && signInAgain ? (
                    <div
                      className="contents"
                      // A sign-in button stops the click, so this sees it on the way in.
                      onClickCapture={(event) => returnFocusToProvider(event.currentTarget)}
                    >
                      {signInAgain}
                    </div>
                  ) : null}
                </AccountActionPlace>
              </div>
            </div>
            <Collapse id={panelId} open={open} keepMounted>
              <div className="@min-[440px]/providers:pl-6">
                <AccountSignInTransition
                  form={signIn ?? directory.signIn(id)}
                  open={open && visible}
                  finishing={finishingSignIn}
                >
                  {(description || action) && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-3 text-settings-detail text-muted-foreground">
                      {description && <div className="min-w-0 flex-1 basis-60">{description}</div>}
                      {action}
                    </div>
                  )}
                  <AccountActionPlace value={accountActionPlace(provider, 'account_row')}>
                    <ProviderName value={name}>{children}</ProviderName>
                  </AccountActionPlace>
                </AccountSignInTransition>
              </div>
            </Collapse>
          </div>
        </div>
      </Collapse>
    </Collapsible>
  )
}
