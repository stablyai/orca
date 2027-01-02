import { OnboardingLanguageSwitcher } from './OnboardingLanguageSwitcher'
import { useOnboardingLanguageOffer } from './use-onboarding-language-offer'
import { useCallback, useEffect, useRef, useState } from 'react'
import { FocusScope, useComposedRefs } from 'radix-ui/internal'
import { currentFocusTarget, returnFocusFromBody } from '@/components/languages/focus-return'
import { cn } from '@/lib/class-names'
import { subscribeOverlayCloses } from '@/lib/overlay-interaction/overlay-focus-ownership'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import {
  getScreenSubmitModifierLabel,
  isScreenSubmitShortcut
} from '@/lib/keyboard/screen-submit-shortcut'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { OnboardingState } from '#shared/onboarding/onboarding-state-types'
import { AgentStep } from './AgentStep'
import { ThemeStep } from './ThemeStep'
import { NotificationStep } from './NotificationStep'
import { IntegrationsStep } from './IntegrationsStep'
import { WindowsTerminalStep } from './WindowsTerminalStep'
import { useOnboardingFlow } from './use-onboarding-flow'
import { OnboardingSkipConfirmationDialog } from './OnboardingSkipConfirmationDialog'
import { OnboardingFooter } from './OnboardingFooter'
import {
  isDialogOpenOverOnboarding,
  shouldRequestOnboardingSkipConfirmation
} from './onboarding-dismiss-target'
import logo from '../../../../../resources/logo.svg'
import { useTranslate } from '@/i18n/use-translate'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useScrollEdgeFades } from '@/lib/list-interaction/use-scroll-edge-fades'
import { AgentSurfaceStep } from './AgentSurfaceStep'
import { OnboardingLanguageLoading } from './OnboardingLanguageLoading'
import { stepCopy } from './onboarding-step-copy'
import { OnboardingStepper } from './OnboardingStepper'

type OnboardingFlowProps = {
  onboarding: OnboardingState
  onOnboardingChange: (state: OnboardingState) => void
}

/** A menu that opened the setup is gone when it closes, so return to that menu's button. */
function openerOutsideMenus(opener: HTMLElement | null): HTMLElement | null {
  const menu = opener?.closest('[role="menu"]')
  return menu
    ? openerOutsideMenus(document.getElementById(menu.getAttribute('aria-labelledby') ?? ''))
    : opener
}

/** Keeps focus in the setup while it shows, then returns it unless something else has it. */
function useSetupFocus({ busyLabel, setLifecycleRootRef }: ReturnType<typeof useOnboardingFlow>) {
  const rootRef = useRef<HTMLDivElement>(null)
  const ref = useComposedRefs(setLifecycleRootRef, rootRef)
  const openerRef = useRef<HTMLElement | null>(null)
  const lastFocusRef = useRef<HTMLElement | null>(null)
  useEffect(
    () =>
      // Dialogs without a trigger leave focus on the body.
      subscribeOverlayCloses(() => {
        returnFocusFromBody(lastFocusRef.current)
        returnFocusFromBody(rootRef.current)
      }),
    []
  )
  useEffect(() => {
    if (busyLabel) {
      // The focused button is now disabled, and Radix cannot return focus to it.
      rootRef.current?.focus({ preventScroll: true })
    }
  }, [busyLabel])
  useEffect(() => () => returnFocusFromBody(openerRef.current), [])
  return {
    ref,
    onMountAutoFocus: (event: Event) => {
      event.preventDefault()
      openerRef.current = openerOutsideMenus(currentFocusTarget()) ?? openerRef.current
      rootRef.current?.focus({ preventScroll: true })
    },
    onUnmountAutoFocus: (event: Event) => event.preventDefault(),
    onFocus: (event: React.FocusEvent<HTMLDivElement>) => {
      if (event.currentTarget.contains(event.target)) {
        lastFocusRef.current = event.target
      }
    }
  }
}

export default function OnboardingFlow({
  onboarding,
  onOnboardingChange
}: OnboardingFlowProps): React.JSX.Element {
  const t = useTranslate()
  const flow = useOnboardingFlow(onboarding, onOnboardingChange)
  const stepFades = useScrollEdgeFades<HTMLDivElement>()
  const continueShortcutModifierLabel = getScreenSubmitModifierLabel()
  const { currentStep, stepIndex, busyLabel } = flow
  const { canNavigate, waitingForSettings } = flow
  const noChatAgentDetected =
    !flow.isDetectingAgents && flow.chatDetected !== null && flow.chatDetected.length === 0
  const copy =
    currentStep.id === 'agent' && flow.agentSurface === 'chat'
      ? stepCopy.agent_chat
      : stepCopy[currentStep.id]
  const shouldShowSetUpLater = currentStep.id !== 'notifications'
  const shouldShowFooterBusy = Boolean(busyLabel)
  const footerPrimaryLabel =
    busyLabel ??
    (currentStep.id === 'notifications' && flow.needsProject
      ? t('components.onboarding.flow.actions.addFirstProject', 'Add your first project')
      : t('components.onboarding.flow.actions.continue', 'Continue'))
  const languageOffer = useOnboardingLanguageOffer(onboarding.lastCompletedStep)
  const [languagePickerOpen, setLanguagePickerOpen] = useState(false)
  const [skipConfirmOpen, setSkipConfirmOpen] = useState(false)
  if (waitingForSettings && (skipConfirmOpen || languagePickerOpen)) {
    setSkipConfirmOpen(false)
    setLanguagePickerOpen(false)
  }
  const skipConfirmAdvancedViaRef = useRef<'button' | 'keyboard'>('button')
  const { next: flowNext, dismissOnboarding: flowDismissOnboarding } = flow

  const requestSkipConfirmation = useCallback(
    (advancedVia: 'button' | 'keyboard') => {
      if (!canNavigate() || busyLabel || skipConfirmOpen || languagePickerOpen) {
        return
      }
      skipConfirmAdvancedViaRef.current = advancedVia
      setSkipConfirmOpen(true)
    },
    [busyLabel, canNavigate, skipConfirmOpen, languagePickerOpen]
  )

  const confirmSkipOnboarding = useCallback(() => {
    const advancedVia = skipConfirmAdvancedViaRef.current
    setSkipConfirmOpen(false)
    void flowDismissOnboarding(advancedVia)
  }, [flowDismissOnboarding])

  // Depend on stable callbacks/step ID so the changing flow object cannot churn the key listener.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!canNavigate() || languagePickerOpen || skipConfirmOpen || isDialogOpenOverOnboarding()) {
        return
      }
      // Do not submit while typing in clone URL or another editable field.
      if (isEditableTarget(event.target)) {
        return
      }
      // Continue uses the screen submit shortcut rather than configurable app-command bindings.
      if (!isScreenSubmitShortcut(event)) {
        return
      }
      event.preventDefault()
      void flowNext('keyboard')
    }
    addAppKeyListener('keydown', onKeyDown)
    return () => removeAppKeyListener('keydown', onKeyDown)
  }, [canNavigate, flowNext, languagePickerOpen, skipConfirmOpen])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        event.key !== 'Escape' ||
        isImeOwnedKeyboardEvent(event) ||
        skipConfirmOpen ||
        languagePickerOpen ||
        isDialogOpenOverOnboarding()
      ) {
        return
      }
      event.preventDefault()
      requestSkipConfirmation('keyboard')
    }
    addAppKeyListener('keydown', onKeyDown)
    return () => removeAppKeyListener('keydown', onKeyDown)
  }, [requestSkipConfirmation, skipConfirmOpen, languagePickerOpen])

  const setupFocus = useSetupFocus(flow)

  if (waitingForSettings) {
    return <OnboardingLanguageLoading />
  }

  return (
    <TooltipProvider skipDelayDuration={0}>
      <div
        className="fixed inset-0 z-[100] flex items-center justify-center overflow-hidden bg-black/50 p-4 text-foreground"
        data-onboarding-overlay
        onPointerDown={(event) => {
          if (!shouldRequestOnboardingSkipConfirmation(event)) {
            return
          }
          requestSkipConfirmation('button')
        }}
      >
        <div
          className="absolute inset-x-0 top-0 h-8"
          style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
        />

        <FocusScope.Root
          {...setupFocus}
          trapped
          loop
          role="dialog"
          aria-label={t('auto.components.onboarding.OnboardingFlow.277ba45540', 'Orca onboarding')}
          aria-modal="true"
          data-onboarding-modal
          className={cn(
            'relative flex h-[calc(100vh-2rem)] max-h-[960px] min-h-0 w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-[0_10px_24px_rgba(0,0,0,0.18)] transition-[max-width] duration-[760ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
            'max-w-[1100px] outline-none'
          )}
        >
          <div className="relative flex h-full min-h-0 flex-col px-6 pb-6 pt-8 sm:px-8 sm:pb-8 sm:pt-9 [@media(max-height:620px)]:py-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 text-base font-semibold tracking-tight">
                <img
                  src={logo}
                  alt=""
                  aria-hidden="true"
                  className="h-7 w-auto shrink-0 invert dark:invert-0"
                />
                <span>{t('auto.components.onboarding.OnboardingFlow.a249f81538', 'Orca')}</span>
              </div>
              <OnboardingLanguageSwitcher
                offer={languageOffer}
                open={languagePickerOpen}
                onOpenChange={setLanguagePickerOpen}
              />
            </div>

            <div className="mt-10 flex items-center gap-2 [@media(max-height:620px)]:mt-3 transition-[margin-top] duration-[760ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none">
              <OnboardingStepper
                progressSteps={flow.progressSteps}
                stepIndex={stepIndex}
                progressStepIndex={flow.progressStepIndex}
                onJump={flow.jumpToStep}
              />
            </div>

            <div className="mt-8 shrink-0 [@media(max-height:620px)]:mt-3">
              {stepIndex === 0 && (
                <div className="mb-2 text-xs font-medium uppercase tracking-[0.18em] text-muted-foreground">
                  {t('auto.components.onboarding.OnboardingFlow.1b5e182e9f', 'Welcome to Orca')}
                </div>
              )}
              <h1 className="text-[34px] font-semibold leading-[1.15] tracking-tight text-foreground [@media(max-height:620px)]:text-xl">
                {copy.title}
              </h1>
              {copy.subtitle ? (
                <p className="mt-3 text-[15px] leading-relaxed text-muted-foreground [@media(max-height:620px)]:mt-1 [@media(max-height:620px)]:text-[13px]">
                  {copy.subtitle}
                </p>
              ) : null}
            </div>

            <div
              ref={stepFades.ref}
              className={cn(
                'min-h-0 flex-1 [@media(max-height:620px)]:mt-4 transition-[margin-top] duration-[760ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
                // Agent permissions stay outside the capped grid scroll; other steps use the outer scroller.
                currentStep.id === 'agent'
                  ? 'mt-10 flex flex-col overflow-hidden'
                  : cn('scrollbar-sleek mt-10 overflow-y-auto pr-1', stepFades.className)
              )}
            >
              {currentStep.id === 'agent_surface' && (
                <AgentSurfaceStep
                  agentSurface={flow.agentSurface}
                  onSelect={flow.setAgentSurface}
                  noChatAgentDetected={noChatAgentDetected}
                />
              )}
              {currentStep.id === 'agent' && (
                <AgentStep
                  agentSurface={flow.agentSurface}
                  onAgentSurfaceChange={flow.setAgentSurface}
                  chatAgents={flow.chatAgents}
                  chatDetected={flow.chatDetected}
                  nativeChatProviders={flow.settings?.nativeChatProviders}
                  selectedAgent={flow.selectedAgent}
                  onSelect={flow.setSelectedAgent}
                  detectedSet={flow.detectedSet}
                  isDetecting={flow.isDetectingAgents}
                  yoloPermissions={flow.yoloPermissions}
                  onYoloPermissionsChange={flow.setYoloPermissions}
                />
              )}
              {currentStep.id === 'theme' && (
                <ThemeStep
                  theme={flow.theme}
                  onThemeChange={flow.setTheme}
                  settings={flow.settings}
                  updateSettings={flow.updateSettings}
                  lookBaseline={flow.themeLookBaseline}
                  onLookBaselineChange={flow.setThemeLookBaseline}
                />
              )}
              {currentStep.id === 'notifications' && (
                <NotificationStep settings={flow.settings} updateSettings={flow.updateSettings} />
              )}
              {currentStep.id === 'integrations' && <IntegrationsStep />}
              {currentStep.id === 'windows_terminal' && (
                <WindowsTerminalStep
                  settings={flow.settings}
                  updateSettings={flow.updateSettings}
                />
              )}
            </div>

            <OnboardingFooter
              shouldShowSetUpLater={shouldShowSetUpLater}
              busyLabel={busyLabel}
              onSetUpLater={() => void flow.setUpLater()}
              stepIndex={stepIndex}
              onBack={flow.back}
              showPrimary
              primaryBusy={shouldShowFooterBusy}
              primaryLabel={footerPrimaryLabel}
              shortcutModifierLabel={continueShortcutModifierLabel}
              onPrimary={() => void flow.next()}
            />
          </div>
        </FocusScope.Root>
        <OnboardingSkipConfirmationDialog
          open={skipConfirmOpen}
          onOpenChange={setSkipConfirmOpen}
          onSkip={confirmSkipOnboarding}
        />
      </div>
    </TooltipProvider>
  )
}
