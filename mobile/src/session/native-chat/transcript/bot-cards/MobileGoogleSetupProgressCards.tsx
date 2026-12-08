// The live step list, the card for a step the person does, and where the setup is stuck. The work
// itself happens in Google Cloud on the computer; from the phone the owner answers what they can.
import { useState } from 'react'
import { cn, Pressable, View } from '../../../../ui/primitives'
import { Text, type TextTone } from '../../../../ui/components/Text'
import { Check } from 'lucide-react-native'
import {
  googleSetupFoldedSteps,
  googleSetupProgressView,
  googleSetupShownStepStatus,
  googleSetupStepCardView
} from '../../../../../../src/shared/google/google-setup-card-view'
import type { GoogleSetupStep } from '../../../../../../src/shared/google/google-setup-run'
import { intlLocaleFor } from '../../../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../../../i18n/use-mobile-translation'
import { transcriptPressed, zoomedText } from '../messages/mobile-native-chat-message-styles'
import { MobileNativeChatNoticePill } from '../notices/MobileNativeChatNoticePill'
import { MobileBotCardActions } from './MobileBotCardFrame'
import { googleSetupStepNotes, googleSetupStepTitle } from './mobile-google-setup-copy'
import {
  MobileGoogleSetupError,
  MobileGoogleSetupFrame,
  MobileGoogleSetupMuted,
  MobileGoogleSetupNotes,
  MobileGoogleSetupOnComputer,
  MobileGoogleSetupReceipt,
  useMobileGoogleSetupAnswer,
  type MobileGoogleSetupScope
} from './MobileGoogleSetupCardParts'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { ICON_STROKE } from '../../../../ui/icon'
import { MobileGoogleSetupBlockerPanel } from './MobileGoogleSetupBlockerPanel'

function StepMark({ index, status }: { index: number; status: string }): React.JSX.Element {
  const colors = useUiColors()
  const ring =
    status === 'done'
      ? MARK_RING.done
      : status === 'active'
        ? MARK_RING.active
        : status === 'needs-user'
          ? MARK_RING.you
          : MARK_RING.pending
  const tone: TextTone =
    status === 'active' ? 'foreground' : status === 'needs-user' ? 'warning' : 'muted'
  return (
    <View className={cn('size-5 items-center justify-center rounded-full border-2', ring)}>
      {status === 'done' ? (
        <Check size={16} color={colors.card} strokeWidth={ICON_STROKE} />
      ) : (
        <Text variant="caption" weight="bold" tone={tone}>
          {index + 1}
        </Text>
      )}
    </View>
  )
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
  // The paused panel offers it already, as one of its buttons.
  const letMe = view.panel?.actions.some((action) => action.id === 'let-me') ? null : view.letMe
  const services = run.services ?? []
  const [expanded, setExpanded] = useState(false)
  const { before, after } = expanded
    ? { before: 0, after: 0 }
    : googleSetupFoldedSteps(run, view.steps)
  // Either folded line opens the whole list.
  const fold = (mark: React.ReactNode, label: string) => (
    <Pressable
      accessibilityRole="button"
      hitSlop={6}
      onPress={() => setExpanded(true)}
      className={STEP}
      style={({ pressed }) => pressed && transcriptPressed}
    >
      {mark}
      <Text variant="subhead" tone="muted" style={zoomedText('subhead', fontScale)}>
        {label}
      </Text>
    </Pressable>
  )
  const state =
    view.state === 'done'
      ? t('chat.botCards.google.progress.done', 'Done')
      : view.state === 'waiting'
        ? t('chat.botCards.google.progress.waiting', 'Waiting for you')
        : view.state === 'working'
          ? t('chat.botCards.google.progress.working', 'Working')
          : view.state === 'stopped'
            ? t('chat.botCards.google.progress.stopped', 'Stopped')
            : null
  return (
    <MobileGoogleSetupFrame
      heading={t('chat.botCards.google.progress.heading', 'Setting up Google')}
      trailing={state}
      trailingTone={view.state === 'waiting' ? 'ask' : undefined}
      fontScale={fontScale}
    >
      <View className="gap-2">
        {before > 0
          ? fold(
              <StepMark index={0} status="done" />,
              t('chat.botCards.google.progress.doneCount', '{{count}} steps done', {
                count: before
              })
            )
          : null}
        {view.steps.slice(before, view.steps.length - after).map((step, offset) => {
          const entry = run.steps[step]
          const status = googleSetupShownStepStatus(run, step)
          // A stopped run's open step drops what it asked of the person.
          const note = status === (entry?.status ?? 'pending') ? entry?.note : null
          return (
            <View key={step} className={STEP}>
              <StepMark index={before + offset} status={status} />
              <View className="min-w-0 flex-1">
                <Text
                  variant="subhead"
                  tone={status === 'pending' ? 'muted' : 'foreground'}
                  style={zoomedText('subhead', fontScale)}
                >
                  {googleSetupStepTitle(t, locale, step, services)}
                </Text>
                {note ? (
                  <Text
                    variant="caption"
                    tone={status === 'needs-user' ? 'warning' : 'muted'}
                    style={zoomedText('caption', fontScale)}
                  >
                    {note}
                  </Text>
                ) : null}
                {step === 'account' && view.switchAccount ? (
                  <StepLink
                    label={t('chat.botCards.google.otherAccount', 'Switch account')}
                    disabled={busy}
                    onPress={() => void answer('account', ['other'])}
                    fontScale={fontScale}
                  />
                ) : null}
              </View>
            </View>
          )
        })}
        {after > 0
          ? fold(
              <View className="w-5" />,
              t('chat.botCards.google.progress.more', '+ {{count}} more steps', { count: after })
            )
          : null}
      </View>
      <MobileGoogleSetupError text={error} fontScale={fontScale} />
      {view.panel ? (
        <MobileGoogleSetupBlockerPanel key={view.panel.kind} scope={scope} blocker={view.panel} />
      ) : null}
      {letMe ? (
        <MobileBotCardActions>
          <MobileNativeChatNoticePill
            label={t('chat.botCards.google.letMe', 'Let me do this one')}
            disabled={busy}
            onPress={() => void answer('step', ['let-me', letMe])}
          />
        </MobileBotCardActions>
      ) : null}
      {view.state === 'stopped' && newest ? (
        <MobileGoogleSetupReceipt
          text={t('chat.botCards.google.receipt.stopped', 'Setup stopped')}
          fontScale={fontScale}
        />
      ) : null}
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
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      hitSlop={12}
      onPress={onPress}
      className="self-start pt-0.5"
      style={({ pressed }) => pressed && transcriptPressed}
    >
      <Text variant="caption" weight="semibold" style={zoomedText('caption', fontScale)}>
        {label}
      </Text>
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
  return (
    <MobileGoogleSetupFrame
      heading={t('chat.botCards.google.step.headingCount', 'Your turn · {{n}} of {{total}}', {
        n: view.n,
        total: view.total
      })}
      trailing={
        view.watching && !busy ? t('chat.botCards.google.step.watching', 'Watching the page') : null
      }
      title={googleSetupStepTitle(t, locale, step, run.services ?? [])}
      meta={view.acts ? lead : null}
      fontScale={fontScale}
    >
      {view.done ? (
        <MobileGoogleSetupReceipt
          text={t('chat.botCards.google.receipt.done', '✓ Done')}
          fontScale={fontScale}
        />
      ) : view.handedBack ? (
        <MobileGoogleSetupReceipt
          text={t('chat.botCards.google.receipt.takeOver', '✓ {{bot}} takes over from here', {
            bot: scope.botName
          })}
          fontScale={fontScale}
        />
      ) : view.ended ? null : !view.acts ? (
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
          <MobileGoogleSetupError text={error} fontScale={fontScale} />
          <MobileBotCardActions>
            <MobileNativeChatNoticePill
              label={t('chat.botCards.google.done', 'Done')}
              primary
              disabled={busy}
              onPress={() => void answer('step', ['done', step])}
            />
            {view.takeOver ? (
              <MobileNativeChatNoticePill
                label={t('chat.botCards.google.takeOver', 'Take over from here')}
                disabled={busy}
                onPress={() => void answer('step', ['take-over', step])}
              />
            ) : null}
          </MobileBotCardActions>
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

// A step's 20 pt numbered ring: Paper has no stepper, so a radius-full mark in the step's tone.
const MARK_RING = {
  pending: 'border-muted-foreground',
  active: 'border-foreground',
  you: 'border-warning-text',
  done: 'border-muted-foreground bg-muted-foreground'
} as const
const STEP = 'flex-row items-start gap-3'
