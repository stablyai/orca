import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  QUIBO_ONBOARDING_STEPS,
  type QuiboOnboardingOrg,
  type QuiboOnboardingStep
} from './quibo-onboarding-progress'
import { QUIBO_SHELL_THEME_VARS } from './quibo-shell-types'
import { QuiboConnectComputerDialog } from './QuiboConnectComputerDialog'
import { describeClaudeLogin, QuiboOnboardingClaudeStep } from './QuiboOnboardingClaudeStep'
import { QuiboOnboardingCodeStep } from './QuiboOnboardingCodeStep'
import { QuiboOnboardingOrganisationStep } from './QuiboOnboardingOrganisationStep'
import {
  QuiboOnboardingSlackRow,
  QuiboOnboardingSummary,
  type QuiboOnboardingSummaryRow
} from './QuiboOnboardingSummary'
import { onboardingStepText } from './quibo-onboarding-text'
import { QuiboOrgIntegrationsPage } from './QuiboOrgPages'
import { formatComputerName } from './QuiboTopBar'
import type { QuiboAddOrganisation } from './use-quibo-add-organisation'
import { useQuiboClaudeLogin } from './use-quibo-claude-login'
import type { useQuiboOrgNotion } from './use-quibo-org-notion'
import type { QuiboShellState } from './use-quibo-shell-state'

function StepList({ step }: { step: QuiboOnboardingStep }): React.JSX.Element {
  const t = useTranslate()
  const current = QUIBO_ONBOARDING_STEPS.indexOf(step)
  return (
    <ol
      aria-label={t('quibo.shell.onboarding.steps', 'Setup steps')}
      className="flex gap-1.5 px-5 pt-5 pr-12"
    >
      {QUIBO_ONBOARDING_STEPS.map((id, index) => (
        <li
          key={id}
          aria-current={index === current ? 'step' : undefined}
          className={cn(
            'min-w-0 flex-1 border-t-2 pt-1.5 text-2xs',
            index <= current ? 'border-foreground' : 'border-border',
            index === current ? 'font-medium text-foreground' : 'text-muted-foreground'
          )}
        >
          <span className="sr-only @lg:not-sr-only @lg:block @lg:truncate">
            {onboardingStepText(id, t).label}
          </span>
        </li>
      ))}
    </ol>
  )
}

export function QuiboOnboardingWizard({
  add,
  state,
  notion,
  repos,
  onOpenAccounts
}: {
  add: QuiboAddOrganisation
  state: QuiboShellState
  /** Of the organisation selected in the shell. */
  notion: ReturnType<typeof useQuiboOrgNotion>
  repos: readonly Repo[]
  onOpenAccounts: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { memory, closeFlow, draft, setDraft, restoreFocus } = add
  const { step, org } = memory.progress ?? { step: 'welcome' as const, org: null }
  const [pairing, setPairing] = useState(false)
  // Answers older than this can still miss an organisation that was just saved.
  const [askedAt, setAskedAt] = useState(() => Date.now())
  const headingRef = useRef<HTMLDivElement | null>(null)
  const { activeComputer, activeOrg, computers, orgs, target, selectComputer, selectOrg } = state

  const onItsComputer = org !== null && activeComputer.id === org.computerId
  const summary = (onItsComputer && orgs.find(({ name }) => name === org.name)) || null
  const computerGone = org !== null && !computers.some(({ id }) => id === org.computerId)
  const missing =
    computerGone ||
    (onItsComputer &&
      !summary &&
      !state.orgsLoading &&
      !state.orgsError &&
      (state.lastSyncedAt ?? 0) > askedAt)
  // Every step below acts on the shell's selection, so it follows the organisation being set up.
  useEffect(() => {
    if (!org || computerGone) {
      return
    }
    if (activeComputer.id !== org.computerId) {
      selectComputer(org.computerId)
    } else if (summary && activeOrg?.name !== org.name) {
      selectOrg(org.name)
    }
  }, [org, computerGone, activeComputer.id, activeOrg?.name, summary, selectComputer, selectOrg])

  // The pressed button is gone on the next step, so the heading takes the focus.
  useEffect(() => headingRef.current?.focus(), [step])

  const setTourBlocker = appStoreActions.setContextualToursBlockingSurfaceVisible
  useEffect(() => {
    setTourBlocker(true)
    return () => setTourBlocker(false)
  }, [setTourBlocker])

  const claude = useQuiboClaudeLogin(target, step === 'claude' || step === 'done')
  // Local also stands for All Machines, where the steps act on this computer.
  const computer =
    target.kind === 'local'
      ? t('quibo.shell.onboarding.thisComputer', 'this computer')
      : formatComputerName(activeComputer.label)

  const go = (next: QuiboOnboardingStep): void => memory.setProgress({ step: next, org })
  const setOrg = (next: QuiboOnboardingOrg | null): void => {
    setAskedAt(Date.now())
    memory.setProgress({ step: 'organisation', org: next })
  }
  const index = QUIBO_ONBOARDING_STEPS.indexOf(step)
  const orgSelected = summary !== null && activeOrg?.name === summary.name
  const notionStatus = orgSelected ? notion.status : null
  const ownNotion = Boolean(notionStatus?.connected && notionStatus.scope === 'own')
  const complete: Record<QuiboOnboardingStep, boolean> = {
    welcome: true,
    claude: claude.login.kind === 'signed-in',
    organisation: summary !== null,
    code: repos.length > 0,
    tickets: ownNotion,
    done: true
  }
  const text = onboardingStepText(step, t)
  const summaryRows: QuiboOnboardingSummaryRow[] = [
    {
      step: 'claude',
      label: t('quibo.shell.onboarding.claudeTitle', 'Your Claude account'),
      value: describeClaudeLogin(claude.login, computer, t),
      ready: complete.claude
    },
    {
      step: 'organisation',
      label: t('quibo.shell.onboarding.organisationLabel', 'Organisation'),
      value: summary
        ? summary.online
          ? summary.name
          : t(
              'quibo.shell.onboarding.summaryOffline',
              '{{organisation}}: its engine does not answer',
              {
                organisation: summary.name
              }
            )
        : org || state.orgsError
          ? t('quibo.shell.onboarding.couldNotRead', 'Could not be read')
          : orgs.length > 0
            ? t('quibo.shell.onboarding.summaryNoNew', 'No organisation was added in this setup')
            : t('quibo.shell.onboarding.summaryNone', 'None'),
      ready: summary?.online ?? false
    },
    {
      step: 'code',
      label: t('quibo.shell.onboarding.repositories', 'Repositories'),
      value:
        repos.length > 0
          ? repos.map(({ displayName }) => displayName).join(', ')
          : t('quibo.shell.onboarding.summaryNone', 'None'),
      ready: complete.code
    },
    {
      step: 'tickets',
      label: t('quibo.shell.onboarding.notionTickets', 'Notion tickets'),
      value: ownNotion
        ? notionStatus?.workspace?.workspaceName
          ? t('quibo.shell.notion.connectedTo', 'Connected to {{workspace}}.', {
              workspace: notionStatus.workspace.workspaceName
            })
          : t('components.NotionSetupSteps.connected', 'Connected.')
        : orgSelected && notion.checking
          ? t('quibo.shell.engine.checking', 'Checking…')
          : orgSelected && !notionStatus
            ? t('quibo.shell.onboarding.couldNotRead', 'Could not be read')
            : orgSelected
              ? t('quibo.shell.onboarding.notConnected', 'Not connected')
              : t('quibo.shell.onboarding.notionNeedsOrg', 'Needs an organisation first'),
      ready: ownNotion
    }
  ]

  return (
    <Dialog open onOpenChange={(open) => !open && closeFlow(step === 'done')}>
      <DialogContent
        surface="opaque-panel"
        data-testid="quibo-onboarding"
        data-step={step}
        className="@container dark flex h-[min(42rem,calc(100dvh-2rem))] flex-col overflow-hidden sm:max-w-[640px]"
        style={QUIBO_SHELL_THEME_VARS as React.CSSProperties}
        // A click beside it would throw away a half-filled form.
        onInteractOutside={(event) => event.preventDefault()}
        onEscapeKeyDown={(event) => {
          if (event.target instanceof Element && event.target.closest('.xterm')) {
            event.preventDefault()
          }
        }}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          headingRef.current?.focus()
        }}
        onCloseAutoFocus={restoreFocus}
      >
        <StepList step={step} />
        <div
          key={step}
          className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 py-5 scrollbar-sleek"
        >
          <div ref={headingRef} tabIndex={-1} className="outline-none">
            <DialogTitle>{text.title}</DialogTitle>
            <DialogDescription className="mt-1">{text.description}</DialogDescription>
          </div>
          {org && step !== 'done' ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span className="min-w-0 truncate">
                {t('quibo.shell.onboarding.settingUp', 'Setting up {{organisation}}', {
                  organisation: org.name
                })}
              </span>
              <Button type="button" size="xs" variant="ghost" onClick={() => setOrg(null)}>
                {t('quibo.shell.onboarding.otherOrganisation', 'Set up another organisation')}
              </Button>
            </div>
          ) : null}
          {step === 'welcome' ? (
            <div className="flex flex-col gap-3 text-[13px] text-muted-foreground">
              <p>
                {t(
                  'quibo.shell.onboarding.welcomeSteps',
                  'The next steps connect your Claude account, an organisation, your repositories and Notion.'
                )}
              </p>
              <p>
                {t(
                  'quibo.shell.onboarding.welcomeSkip',
                  'You can skip any step, or close this window and continue later from the + button. Organisations that you already have keep their own connections.'
                )}
              </p>
            </div>
          ) : step === 'claude' ? (
            <QuiboOnboardingClaudeStep
              target={target}
              computer={computer}
              claude={claude}
              onOpenAccounts={onOpenAccounts}
            />
          ) : step === 'organisation' ? (
            <QuiboOnboardingOrganisationStep
              state={state}
              org={org}
              summary={summary}
              missing={missing}
              draft={draft}
              onDraftChange={setDraft}
              onOrg={setOrg}
              onConnectComputer={() => setPairing(true)}
            />
          ) : step === 'code' ? (
            <QuiboOnboardingCodeStep target={target} computer={computer} repos={repos} />
          ) : step === 'tickets' ? (
            <>
              {summary && orgSelected ? (
                <QuiboOrgIntegrationsPage
                  org={summary}
                  target={target}
                  notion={notion}
                  keepsShared
                />
              ) : (
                <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border px-4 py-3">
                  <p role="status" className="min-w-48 flex-1 text-xs text-muted-foreground">
                    {org && !missing
                      ? t('quibo.shell.engine.checking', 'Checking…')
                      : t(
                          'quibo.shell.onboarding.ticketsNeedOrg',
                          'Notion belongs to an organisation, so connect one first.'
                        )}
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => go('organisation')}
                  >
                    {t('quibo.shell.onboarding.goToOrganisation', 'Go to Organisation')}
                  </Button>
                </div>
              )}
              <QuiboOnboardingSlackRow />
            </>
          ) : (
            <>
              <QuiboOnboardingSummary rows={summaryRows} onGo={go} />
              <QuiboOnboardingSlackRow />
            </>
          )}
        </div>
        <div className="flex items-center gap-2 border-t border-border px-5 py-3">
          {index > 0 ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => go(QUIBO_ONBOARDING_STEPS[index - 1])}
            >
              {t('quibo.shell.onboarding.back', 'Back')}
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            className="ml-auto"
            data-testid="quibo-onboarding-next"
            variant={complete[step] ? 'default' : 'outline'}
            onClick={() => {
              if (step === 'done') {
                state.setSection('home')
                closeFlow(true)
              } else {
                go(QUIBO_ONBOARDING_STEPS[index + 1])
              }
            }}
          >
            {step === 'welcome'
              ? t('quibo.shell.onboarding.start', 'Get started')
              : step === 'done'
                ? t('quibo.shell.onboarding.openHome', 'Open Home')
                : complete[step]
                  ? t('quibo.shell.onboarding.continue', 'Continue')
                  : t('quibo.shell.onboarding.skip', 'Skip for now')}
          </Button>
        </div>
        {pairing ? (
          <QuiboConnectComputerDialog
            onClose={() => setPairing(false)}
            onCloseAutoFocus={() => {}}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
