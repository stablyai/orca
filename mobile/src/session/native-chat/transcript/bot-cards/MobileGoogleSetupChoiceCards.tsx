// The setup's choice cards on the phone: how to do it, which Google account, which services. A tap
// records the answer and tells the bot without a chat message; the card leaves a capsule.
import { useState } from 'react'
import { View } from 'react-native'
import { CircleCheck, X } from 'lucide-react-native'
import {
  GOOGLE_SERVICE_CHOICES,
  type GoogleServiceChoice
} from '../../../../../../src/shared/google/google-scopes'
import {
  googleSetupAnsweredServices,
  googleSetupChoiceChangeable,
  googleSetupChoiceLocked
} from '../../../../../../src/shared/google/google-setup-card-view'
import { GOOGLE_SETUP_MODES } from '../../../../../../src/shared/google/google-setup-run'
import { intlLocaleFor } from '../../../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../../../i18n/use-mobile-translation'
import { MobileNativeChatAskOptionRow } from '../../input/prompts/MobileNativeChatAskOptionRow'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { MobileBotCardCapsule } from './MobileBotCardFrame'
import { MobileBotCardFooter } from './MobileBotCardParts'
import {
  googleChoiceDescription,
  googleChoiceLabel,
  googleServicesList,
  googleSetupOwnerStep,
  googleSetupPathNote,
  googleSetupPathTitle
} from './mobile-google-setup-copy'
import {
  MobileGoogleSetupError,
  MobileGoogleSetupFrame,
  MobileGoogleSetupMuted,
  useMobileGoogleSetupAnswer,
  type MobileGoogleSetupScope
} from './MobileGoogleSetupCardParts'

/** What an answered choice card leaves: what was chosen, tapped to change it while it still can. */
function ChoiceCapsule({
  label,
  dismissed = false,
  onChange,
  fontScale,
  t
}: {
  label: string
  dismissed?: boolean
  onChange: (() => void) | null
  fontScale: number
  t: Translate
}): React.JSX.Element {
  return (
    <MobileBotCardCapsule
      icon={dismissed ? X : CircleCheck}
      label={label}
      fontScale={fontScale}
      {...(onChange
        ? {
            onPress: onChange,
            accessibilityLabel: `${label}, ${t('chat.botCards.google.receipt.change', 'Change')}`
          }
        : {})}
    />
  )
}

export function MobileGoogleSetupPathCard({
  scope,
  newest
}: {
  scope: MobileGoogleSetupScope
  /** A refused bot change writes the path card again at the bottom; only the newest copy acts. */
  newest: boolean
}): React.JSX.Element {
  const t = useMobileTranslation()
  const { run, fontScale } = scope
  const { busy, error, reopened, reopen, answer } = useMobileGoogleSetupAnswer(scope)
  const answered = run.answers.path?.values[0]
  const chosen = GOOGLE_SETUP_MODES.find((mode) => mode === answered)
  const locked = googleSetupChoiceLocked(run, answered !== undefined, reopened)
  const moved = !newest && !locked
  if (locked && answered !== undefined) {
    return (
      <ChoiceCapsule
        label={
          answered === 'not-now'
            ? t('chat.botCards.google.capsule.dismissed', 'Google setup dismissed')
            : answered === 'import'
              ? t('chat.botCards.google.capsule.imported', 'You added your team’s file')
              : t('chat.botCards.google.capsule.chose', 'You chose {{what}}', {
                  what: chosen ? googleSetupPathTitle(t, chosen) : answered
                })
        }
        dismissed={answered === 'not-now'}
        onChange={newest && googleSetupChoiceChangeable(run) ? reopen : null}
        fontScale={fontScale}
        t={t}
      />
    )
  }
  return (
    <MobileGoogleSetupFrame
      title={t('chat.botCards.google.path.title', 'How should we set it up?')}
      why={
        locked || moved
          ? t('chat.botCards.google.heading', 'Connect Google')
          : t(
              'chat.botCards.google.path.why',
              'You create your own Google app, so your sign-in stays on your computer.'
            )
      }
      step={googleSetupOwnerStep(t, 1)}
      footer={
        locked || moved ? null : (
          <MobileBotCardFooter
            quiet
            actions={[
              {
                label: t('chat.botCards.google.notNow', 'Not now'),
                disabled: busy,
                onPress: () => void answer('path', ['not-now'])
              }
            ]}
            fontScale={fontScale}
          />
        )
      }
      fontScale={fontScale}
    >
      {locked ? null : moved ? (
        <MobileGoogleSetupMuted
          text={t('chat.botCards.google.movedDown', 'Continued further down.')}
          fontScale={fontScale}
        />
      ) : (
        <>
          <View>
            {GOOGLE_SETUP_MODES.map((mode) => (
              <MobileNativeChatAskOptionRow
                key={mode}
                label={googleSetupPathTitle(t, mode)}
                description={googleSetupPathNote(t, mode, scope.botName)}
                selected={false}
                disabled={busy}
                onPress={() => void answer('path', [mode])}
              />
            ))}
          </View>
          {error ? <MobileGoogleSetupError text={error} fontScale={fontScale} /> : null}
        </>
      )}
    </MobileGoogleSetupFrame>
  )
}

export function MobileGoogleSetupAccountCard({
  scope
}: {
  scope: MobileGoogleSetupScope
}): React.JSX.Element {
  const t = useMobileTranslation()
  const { run, fontScale } = scope
  const { busy, error, reopened, reopen, answer } = useMobileGoogleSetupAnswer(scope)
  const answered = run.answers.account?.values[0]
  const locked = googleSetupChoiceLocked(run, answered !== undefined, reopened)
  if (locked && answered !== undefined) {
    return (
      <ChoiceCapsule
        label={t('chat.botCards.google.capsule.chose', 'You chose {{what}}', { what: answered })}
        onChange={googleSetupChoiceChangeable(run) ? reopen : null}
        fontScale={fontScale}
        t={t}
      />
    )
  }
  return (
    <MobileGoogleSetupFrame
      title={t('chat.botCards.google.account.title', 'Which Google account should I use?')}
      why={t('chat.botCards.google.progress.heading', 'Setting up Google')}
      fontScale={fontScale}
    >
      {locked ? null : (
        <>
          <View>
            {(run.accounts ?? []).map((email) => (
              <MobileNativeChatAskOptionRow
                key={email}
                label={email}
                description={
                  /@(gmail|googlemail)\.com$/i.test(email)
                    ? t('chat.botCards.google.account.personal', 'Personal account')
                    : t('chat.botCards.google.account.work', 'Work account')
                }
                selected={false}
                disabled={busy}
                onPress={() => void answer('account', [email])}
              />
            ))}
          </View>
          <MobileGoogleSetupMuted
            text={t(
              'chat.botCards.google.account.note',
              'Every Google Cloud page opens as the account you pick.'
            )}
            fontScale={fontScale}
          />
          {error ? <MobileGoogleSetupError text={error} fontScale={fontScale} /> : null}
        </>
      )}
    </MobileGoogleSetupFrame>
  )
}

export function MobileGoogleSetupServicesCard({
  scope
}: {
  scope: MobileGoogleSetupScope
}): React.JSX.Element {
  const t = useMobileTranslation()
  const locale = intlLocaleFor(useMobileUiLocale())
  const { run, fontScale } = scope
  const { busy, error, reopened, reopen, answer } = useMobileGoogleSetupAnswer(scope)
  const answered = googleSetupAnsweredServices(run)
  const locked = googleSetupChoiceLocked(run, answered !== null, reopened)
  const [picked, setPicked] = useState<GoogleServiceChoice[]>(answered ?? ['gmail'])
  const toggle = (choice: GoogleServiceChoice) =>
    setPicked((current) =>
      current.includes(choice)
        ? current.filter((entry) => entry !== choice)
        : GOOGLE_SERVICE_CHOICES.filter((entry) => entry === choice || current.includes(entry))
    )
  if (locked && answered) {
    return (
      <ChoiceCapsule
        label={t('chat.botCards.google.capsule.chose', 'You chose {{what}}', {
          what: googleServicesList(t, locale, answered)
        })}
        onChange={
          googleSetupChoiceChangeable(run)
            ? () => {
                // From the latest answer, which another device may have changed.
                setPicked(answered)
                reopen()
              }
            : null
        }
        fontScale={fontScale}
        t={t}
      />
    )
  }
  return (
    <MobileGoogleSetupFrame
      title={t('chat.botCards.google.services.title', 'Which Google services should I use?')}
      why={t('chat.botCards.google.heading', 'Connect Google')}
      step={googleSetupOwnerStep(t, 2)}
      footer={
        locked ? null : (
          <MobileBotCardFooter
            actions={[
              {
                label: t('chat.botCards.google.continue', 'Continue'),
                disabled: picked.length === 0 || busy,
                onPress: () => void answer('services', picked)
              }
            ]}
            fontScale={fontScale}
          />
        )
      }
      fontScale={fontScale}
    >
      {locked ? null : (
        <>
          <View>
            {GOOGLE_SERVICE_CHOICES.map((choice) => (
              <MobileNativeChatAskOptionRow
                key={choice}
                label={googleChoiceLabel(t, choice)}
                description={googleChoiceDescription(t, choice)}
                multi
                selected={picked.includes(choice)}
                disabled={busy}
                onPress={() => toggle(choice)}
              />
            ))}
          </View>
          <MobileGoogleSetupMuted
            text={t(
              'chat.botCards.google.services.note',
              'With any of these, I can find people by name. You can add more later.'
            )}
            fontScale={fontScale}
          />
          {error ? <MobileGoogleSetupError text={error} fontScale={fontScale} /> : null}
        </>
      )}
    </MobileGoogleSetupFrame>
  )
}
