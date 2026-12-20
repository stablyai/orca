// The live step list, the card for a step the person does, and where the setup is stuck. The work
// itself happens in Google Cloud on the computer; from the phone the owner answers what they can.
import { useState } from 'react'
import { Pressable, Text } from 'react-native'
import { CircleCheck, Square } from 'lucide-react-native'
import {
  googleSetupFoldedSteps,
  googleSetupProgressView,
  googleSetupShownStepStatus,
  googleSetupStepCardView
} from '../../../../../../src/shared/google/google-setup-card-view'
import type {
  GoogleSetupStep,
  GoogleSetupStepStatus
} from '../../../../../../src/shared/google/google-setup-run'
import { intlLocaleFor } from '../../../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../../../i18n/use-mobile-translation'
import { pressedStyle, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { scaledType } from '../messages/mobile-native-chat-message-styles'
import { MobileBotCardCapsule } from './MobileBotCardFrame'
import {
  MobileBotCardFooter,
  MobileBotCardSteps,
  type MobileBotCardAction,
  type MobileBotCardStep,
  type MobileBotCardStepState
} from './MobileBotCardParts'
import {
  botCardStepChip,
  googleSetupStepNotes,
  googleSetupStepTitle
} from './mobile-google-setup-copy'
import {
  MobileGoogleSetupError,
  MobileGoogleSetupFrame,
  MobileGoogleSetupMuted,
  MobileGoogleSetupNotes,
  MobileGoogleSetupOnComputer,
  useMobileGoogleSetupAnswer,
  type MobileGoogleSetupScope
} from './MobileGoogleSetupCardParts'
import { MobileGoogleSetupBlockerPanel } from './MobileGoogleSetupBlockerPanel'

function stepState(status: GoogleSetupStepStatus): MobileBotCardStepState {
  return status === 'done'
    ? 'done'
    : status === 'pending' || status === 'skipped'
      ? 'todo'
      : 'current'
}

export function MobileGoogleSetupProgressCard({
  scope,
  newest
}: {
  scope: MobileGoogleSetupScope
  newest: boolean
}): React.JSX.Element {
  const t = useMobileTranslation()
  const locale = intlLocaleFor(useMobileUiLocale())
  const { run, blocker, fontScale } = scope
  const { busy, error, answer } = useMobileGoogleSetupAnswer(scope)
  const view = googleSetupProgressView(run, blocker, newest)
  const [expanded, setExpanded] = useState(false)
  if ((view.state === 'done' || view.state === 'stopped') && !view.panel) {
    return (
      <MobileBotCardCapsule
        icon={view.state === 'done' ? CircleCheck : Square}
        label={
          view.state === 'done'
            ? t('chat.botCards.google.capsule.setUp', 'Google setup done')
            : t('chat.botCards.google.capsule.stopped', 'Google setup stopped')
        }
        fontScale={fontScale}
      />
    )
  }
  // The paused panel offers it already, as one of its buttons.
  const letMe = view.panel?.actions.some((action) => action.id === 'let-me') ? null : view.letMe
  const services = run.services ?? []
  const { before, after } = expanded
    ? { before: 0, after: 0 }
    : googleSetupFoldedSteps(run, view.steps)
  const open = view.steps.findIndex((step) => {
    const status = run.steps[step]?.status ?? 'pending'
    return status !== 'done' && status !== 'skipped'
  })
  const steps: MobileBotCardStep[] = view.steps
    .slice(before, view.steps.length - after)
    .map((step, offset) => {
      const entry = run.steps[step]
      const status = googleSetupShownStepStatus(run, step)
      // A stopped run's open step drops what it asked of the person.
      const note = status === (entry?.status ?? 'pending') ? entry?.note : null
      return {
        key: step,
        n: before + offset + 1,
        label: googleSetupStepTitle(t, locale, step, services),
        state: stepState(status),
        note,
        noteAsks: status === 'needs-user',
        extra:
          step === 'account' && view.switchAccount ? (
            <StepLink
              label={t('chat.botCards.google.otherAccount', 'Switch account')}
              disabled={busy}
              onPress={() => void answer('account', ['other'])}
              fontScale={fontScale}
            />
          ) : null
      }
    })
  // Either folded line opens the whole list.
  const unfold = () => setExpanded(true)
  if (before > 0) {
    steps.unshift({
      key: 'before',
      n: 1,
      label: t('chat.botCards.google.progress.doneCount', '{{count}} steps done', {
        count: before
      }),
      state: 'done',
      onPress: unfold
    })
  }
  if (after > 0) {
    steps.push({
      key: 'after',
      n: null,
      label: t('chat.botCards.google.progress.more', '+ {{count}} more steps', { count: after }),
      state: 'todo',
      onPress: unfold
    })
  }
  const letMeAction: MobileBotCardAction | null = letMe
    ? {
        label: t('chat.botCards.google.letMe', 'Let me do this one'),
        disabled: busy,
        onPress: () => void answer('step', ['let-me', letMe])
      }
    : null
  return (
    <MobileGoogleSetupFrame
      title={t('chat.botCards.google.progress.heading', 'Setting up Google')}
      why={
        view.state === 'waiting'
          ? t('chat.botCards.google.progress.waiting', 'Waiting for you')
          : view.state === 'working'
            ? t(
                'chat.botCards.google.progress.whyWorking',
                '{{bot}} is setting up your Google app',
                {
                  bot: scope.botName
                }
              )
            : null
      }
      step={open === -1 ? null : botCardStepChip(t, open + 1, view.steps.length)}
      footer={
        view.panel ? (
          <MobileGoogleSetupBlockerPanel
            key={view.panel.kind}
            scope={scope}
            blocker={view.panel}
            lead={letMeAction ? [letMeAction] : []}
          />
        ) : (
          <MobileBotCardFooter actions={[letMeAction]} fontScale={fontScale} />
        )
      }
      fontScale={fontScale}
    >
      <MobileBotCardSteps steps={steps} fontScale={fontScale} />
      {error ? <MobileGoogleSetupError text={error} fontScale={fontScale} /> : null}
    </MobileGoogleSetupFrame>
  )
}

function StepLink({
  label,
  disabled,
  onPress,
  fontScale
}: {
  label: string
  disabled: boolean
  onPress: () => void
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      hitSlop={12}
      onPress={onPress}
      style={({ pressed }) => [styles.stepLink, pressed && pressedStyle]}
    >
      <Text style={[styles.stepLinkText, scaledType(typography.metaSize, fontScale)]}>{label}</Text>
    </Pressable>
  )
}

export function MobileGoogleSetupStepCard({
  scope,
  step,
  newest
}: {
  scope: MobileGoogleSetupScope
  step: GoogleSetupStep
  newest: boolean
}): React.JSX.Element {
  const t = useMobileTranslation()
  const locale = intlLocaleFor(useMobileUiLocale())
  const { run, fontScale } = scope
  const { busy, error, answer } = useMobileGoogleSetupAnswer(scope)
  const view = googleSetupStepCardView(run, step, newest)
  const lead = run.steps[step]?.note
  const title = googleSetupStepTitle(t, locale, step, run.services ?? [])
  if (view.done || view.handedBack) {
    return (
      <MobileBotCardCapsule
        icon={CircleCheck}
        label={
          view.done
            ? t('chat.botCards.google.capsule.stepDone', 'Done: {{step}}', { step: title })
            : t('chat.botCards.google.capsule.takeOver', '{{bot}} takes over from here', {
                bot: scope.botName
              })
        }
        fontScale={fontScale}
      />
    )
  }
  return (
    <MobileGoogleSetupFrame
      title={title}
      why={view.acts && lead ? lead : t('chat.botCards.google.step.yourTurn', 'Your turn')}
      step={botCardStepChip(t, view.n, view.total)}
      footer={
        view.acts ? (
          <MobileBotCardFooter
            actions={[
              {
                label: t('chat.botCards.google.done', 'Done'),
                disabled: busy,
                onPress: () => void answer('step', ['done', step])
              },
              view.takeOver && {
                label: t('chat.botCards.google.takeOver', 'Take over from here'),
                disabled: busy,
                onPress: () => void answer('step', ['take-over', step])
              }
            ]}
            fontScale={fontScale}
          />
        ) : null
      }
      fontScale={fontScale}
    >
      {view.ended ? null : !view.acts ? (
        <MobileGoogleSetupMuted
          text={t('chat.botCards.google.movedDown', 'Continued further down.')}
          fontScale={fontScale}
        />
      ) : (
        <>
          <MobileGoogleSetupNotes
            notes={googleSetupStepNotes(t, step, run.kind)}
            fontScale={fontScale}
          />
          {view.watching && !busy ? (
            <MobileGoogleSetupMuted
              text={t('chat.botCards.google.step.watching', 'Watching the page')}
              fontScale={fontScale}
            />
          ) : null}
          {error ? <MobileGoogleSetupError text={error} fontScale={fontScale} /> : null}
          <MobileGoogleSetupOnComputer
            text={t(
              'chat.botCards.google.step.onComputer',
              'Do this in Google Cloud on your computer.'
            )}
            fontScale={fontScale}
          />
        </>
      )}
    </MobileGoogleSetupFrame>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  stepLink: { alignSelf: 'flex-start', paddingTop: 2 },
  stepLinkText: { color: colors.textPrimary, fontWeight: '600' }
}))
