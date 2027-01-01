// A Google setup as one card that moves on: connect, what to use, the bot's work, your sign-in. Each
// step asks one thing; other ways to do it are behind More options.
import { useState } from 'react'
import { GOOGLE_BOT_ACCOUNTS_RUNTIME_CAPABILITY } from '#shared/google/google-connect-types'
import type { GoogleServiceChoice } from '../../../../../../src/shared/google/google-scopes'
import type { GoogleSetupCardRef } from '../../../../../../src/shared/google/google-setup-card'
import {
  googleSetupAnsweredServices,
  googleSetupChoiceChangeable,
  googleSetupProgressView,
  googleSetupShownStepStatus,
  googleSetupStepCardView
} from '../../../../../../src/shared/google/google-setup-card-view'
import {
  GOOGLE_SETUP_MODES,
  type GoogleSetupCard
} from '../../../../../../src/shared/google/google-setup-run'
import { MobileConnectorLogo } from '../../../../bots/connectors/MobileConnectorSourceIcon'
import { useRouteCapability } from '../../../../worktree/execution-hosts/use-route-capability'
import { intlLocaleFor } from '../../../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../../../i18n/use-mobile-translation'
import { CHAT_CARD_ICON } from '../kit/mobile-native-chat-card-layout'
import {
  MobileNativeChatCard,
  MobileNativeChatCardNote,
  mobileNativeChatSavedForLater,
  type MobileNativeChatCardProps
} from '../kit/MobileNativeChatCard'
import { useMobileNativeChatDetailsSheet } from '../kit/MobileNativeChatDetailsSheet'
import { MobileNativeChatSettledLine } from '../kit/MobileNativeChatSettledLine'
import { MobileBotCardProgress, type MobileBotCardStep } from './MobileBotCardParts'
import { MobileComposioCardLink } from './MobileComposioCardParts'
import {
  isGoogleSetupStepDone,
  mobileGoogleSetupFace,
  mobileGoogleSetupStepState,
  type MobileGoogleSetupChanging
} from './mobile-google-setup-face'
import {
  googleSetupPathNote,
  googleSetupPathTitle,
  googleSetupStepNotes,
  googleSetupStepTitle
} from './mobile-google-setup-copy'
import { MobileGoogleSetupServices } from './MobileGoogleSetupServices'
import { MobileSetupSheet, type MobileSetupSheetChoice } from './MobileGoogleSetupSheet'
import {
  MobileGoogleSetupConnected,
  mobileGoogleSetupGrant,
  useMobileGoogleSetupSignIn,
  useMobileGoogleSetupStatus,
  useMobileGoogleSetupTurnOn
} from './MobileGoogleSetupConnected'
import {
  GOOGLE_LINE_MARK,
  MobileGoogleSetupNotes,
  useMobileGoogleSetupAnswer,
  type MobileGoogleSetupScope
} from './MobileGoogleSetupCardParts'
import { useMobileGoogleSetupBlocker } from './use-mobile-google-setup-blocker'

type FaceCard = Omit<MobileNativeChatCardProps, 'icon' | 'later' | 'fontScale'> & {
  sheet?: {
    title: string
    steps?: readonly MobileBotCardStep[]
    choices: MobileSetupSheetChoice[]
    note?: string
  }
}

const FIRST_PICKS: GoogleServiceChoice[] = ['gmail', 'calendar']

export function MobileGoogleSetupRunCard({
  scope,
  card
}: {
  scope: MobileGoogleSetupScope
  card: GoogleSetupCardRef
}): React.JSX.Element {
  const t = useMobileTranslation()
  const locale = intlLocaleFor(useMobileUiLocale())
  const { run, blocker, botName, fontScale } = scope
  const { busy, error, answer } = useMobileGoogleSetupAnswer(scope)
  const [changing, setChanging] = useState<MobileGoogleSetupChanging | null>(null)
  const [picked, setPicked] = useState<GoogleServiceChoice[]>(
    () => googleSetupAnsweredServices(run) ?? FIRST_PICKS
  )
  const sheet = useMobileNativeChatDetailsSheet()
  const signIn = useMobileGoogleSetupSignIn(scope)
  const face = mobileGoogleSetupFace(run, blocker, card, changing)
  const signsIn = face.kind === 'connected' || face.kind === 'connect' ? face.kind : null
  const google = useMobileGoogleSetupStatus(scope, signsIn !== null)
  const grant = signsIn && mobileGoogleSetupGrant(scope, signsIn, google)
  const turnOn = useMobileGoogleSetupTurnOn(scope)
  // An older host turns every account on, so the card names one only when there is no other.
  const keepsAccounts = useRouteCapability(GOOGLE_BOT_ACCOUNTS_RUNTIME_CAPABILITY)
  const grantsOne = keepsAccounts || (google?.accounts?.length ?? 0) <= 1
  const stuck = useMobileGoogleSetupBlocker(scope, 'blocker' in face ? face.blocker : null, signIn)
  const send = (which: GoogleSetupCard, values: string[]) => (): void =>
    void answer(which, values).then((took) => took && setChanging(null))
  const onComputer = t('chat.botCards.google.connect.inOrca', 'In Orca on your computer')
  const settingUp = t('chat.botCards.google.progress.heading', 'Setting up Google')

  const view = googleSetupProgressView(run, blocker, true)
  const open = view.steps.findIndex(
    (step) => !isGoogleSetupStepDone(run.steps[step]?.status ?? 'pending')
  )
  const progress = (
    <MobileBotCardProgress
      step={open === -1 ? view.steps.length : open + 1}
      total={view.steps.length}
    />
  )
  const steps = view.steps.map((step): MobileBotCardStep => {
    const entry = run.steps[step]
    const status = googleSetupShownStepStatus(run, step)
    return {
      key: step,
      label: googleSetupStepTitle(t, locale, step, run.services ?? []),
      state: mobileGoogleSetupStepState(status, face.kind === 'stuck'),
      // A stopped run's open step drops what it asked of the person.
      note: status === (entry?.status ?? 'pending') ? entry?.note : null,
      asks: status === 'needs-user'
    }
  })
  /** What the owner can take over while the bot works, stuck or not. */
  const handoffs: MobileSetupSheetChoice[] = []
  if (view.letMe && !blocker?.actions.some((action) => action.id === 'let-me')) {
    handoffs.push({
      label: t('chat.botCards.google.letMe', 'Let me do this one'),
      disabled: busy,
      onPress: send('step', ['let-me', view.letMe])
    })
  }
  if (view.switchAccount) {
    handoffs.push({
      label: t('chat.botCards.google.otherAccount', 'Switch account'),
      disabled: busy,
      onPress: send('account', ['other'])
    })
  }
  /** What gets a stuck setup going, from the `from`th button. Signing in is the setup's own last step. */
  const repairs = (from: number): MobileSetupSheetChoice[] =>
    stuck?.actions.slice(from).filter((action) => action.onPress !== signIn) ?? []
  const ways = (modes: readonly (typeof GOOGLE_SETUP_MODES)[number][]): MobileSetupSheetChoice[] =>
    modes.map((mode) => ({
      label: googleSetupPathTitle(t, mode),
      detail: googleSetupPathNote(t, mode, botName),
      disabled: busy,
      onPress: send('path', [mode])
    }))
  /** What can still change, before the bot starts in Google Cloud. */
  const changes: MobileSetupSheetChoice[] = []
  if (googleSetupChoiceChangeable(run)) {
    if (googleSetupAnsweredServices(run) !== null) {
      changes.push({
        label: t('chat.botCards.google.changeServices', 'Change what {{bot}} can use', {
          bot: botName
        }),
        onPress: () => {
          // From the latest answer, which another device may have changed.
          setPicked(googleSetupAnsweredServices(run) ?? FIRST_PICKS)
          setChanging('services')
        }
      })
    }
    if (run.answers.account && (run.accounts?.length ?? 0) > 1) {
      changes.push({
        label: t('chat.botCards.google.changeAccount', 'Use another Google account'),
        onPress: () => setChanging('account')
      })
    }
    if (run.answers.path) {
      changes.push(...ways(GOOGLE_SETUP_MODES.filter((mode) => mode !== run.mode)))
    }
  }

  const faceCard = (): FaceCard | null => {
    if (grant?.kind === 'sign-in') {
      return {
        title: t('chat.botCards.google.connect.signIn', 'Sign in to Google'),
        text: signIn ? run.account : onComputer,
        actions: [signIn && { label: t('chat.notice.signIn', 'Sign in'), onPress: signIn }]
      }
    }
    if (grant) {
      const account = grant.kind === 'turn-on' ? grant.account : null
      // Signed in, but not for this bot yet: only the owner's press turns it on.
      return {
        title: t('bots.google.turnOn.title', 'Turn on Google for {{name}}?', { name: botName }),
        text: !turnOn ? onComputer : grantsOne ? account : null,
        actionsUnread: account === null,
        actions: [
          turnOn &&
            account !== null && {
              label: t('bots.google.turnOn.confirm', 'Turn on'),
              onPress: () => turnOn(account)
            }
        ]
      }
    }
    switch (face.kind) {
      case 'connected':
      case 'stopped':
        return null
      case 'path':
        return {
          title: t('chat.botCards.google.connectTitle', 'Connect Google'),
          text: t(
            'chat.botCards.google.connectHow',
            '{{bot}} sets it up for you in Google Cloud.',
            {
              bot: botName
            }
          ),
          actions: [
            {
              label: t('tasks.tasksCreateDrawers.connect', 'Connect'),
              pending: busy,
              onPress: send('path', ['do-it-for-me'])
            }
          ],
          sheet: {
            title: t('chat.botCards.google.path.title', 'How should we set it up?'),
            choices: ways(GOOGLE_SETUP_MODES),
            note: t('chat.botCards.google.path.stays', 'Your sign-in stays on your computer.')
          }
        }
      case 'account':
        return {
          title: t('chat.botCards.google.account.which', 'Which Google account?'),
          quiet: true,
          actions: (run.accounts ?? []).map((email) => ({
            label: email,
            disabled: busy,
            onPress: send('account', [email])
          }))
        }
      case 'services':
        return {
          title: t('chat.botCards.google.services.canUse', 'What can {{bot}} use?', {
            bot: botName
          }),
          text: t(
            'chat.botCards.google.services.changesToo',
            'It can read and change what you pick.'
          ),
          actions: [
            {
              label: t('chat.botCards.google.continue', 'Continue'),
              disabled: picked.length === 0,
              pending: busy,
              onPress: send('services', picked)
            }
          ],
          children: (
            <MobileGoogleSetupServices
              picked={picked}
              onChange={setPicked}
              disabled={busy}
              fontScale={fontScale}
            />
          )
        }
      case 'progress': {
        const asks = steps.find((step) => step.asks)
        return {
          title: settingUp,
          text: asks
            ? (asks.note ?? t('chat.botCards.google.progress.waiting', 'Waiting for you'))
            : t('chat.botCards.google.keepChatting', 'You can keep chatting.'),
          children: progress,
          sheet: {
            title: settingUp,
            steps,
            choices: [...handoffs, ...changes]
          }
        }
      }
      case 'stuck': {
        const paused = face.blocker.kind === 'paused'
        return {
          title: paused ? t('chat.botCards.google.paused', 'Google setup is paused') : settingUp,
          text: t('chat.botCards.google.savedSoFar', 'Everything so far is saved.'),
          // Paused says it all already; a refused press still says why.
          problem: paused && !stuck?.refused ? null : stuck?.problem,
          actions: stuck?.actions.slice(0, 2),
          children: stuck?.note ? (
            <MobileNativeChatCardNote fontScale={fontScale}>{stuck.note}</MobileNativeChatCardNote>
          ) : null,
          sheet: {
            title: settingUp,
            steps,
            choices: [...repairs(2), ...handoffs, ...changes]
          }
        }
      }
      case 'step': {
        const step = googleSetupStepCardView(run, face.step, true)
        return {
          title: googleSetupStepTitle(t, locale, face.step, run.services ?? []),
          text: run.steps[face.step]?.note ?? onComputer,
          actions: [
            {
              label: t('chat.botCards.google.done', 'Done'),
              disabled: busy,
              onPress: send('step', ['done', face.step])
            },
            step.takeOver && {
              label: t('chat.botCards.google.letBot', 'Let {{bot}} do it', { bot: botName }),
              disabled: busy,
              onPress: send('step', ['take-over', face.step])
            }
          ],
          children: (
            <>
              <MobileGoogleSetupNotes
                notes={googleSetupStepNotes(t, face.step, run.kind)}
                fontScale={fontScale}
              />
              {progress}
            </>
          ),
          problem: stuck?.refused ? stuck.problem : null,
          sheet: {
            title: settingUp,
            steps,
            choices: [...repairs(0), ...changes],
            // Why the repair is there: the card itself is about the step.
            note: [stuck?.problem.text, stuck?.note].filter(Boolean).join(' ') || undefined
          }
        }
      }
      case 'connect': {
        const wanted = face.blocker?.kind === 'other-account' ? face.blocker : null
        if (wanted && stuck) {
          const keep = wanted.actions.find((action) => action.id === 'keep-account')
          const again = wanted.actions.find((action) => action.id === 'sign-in-again')
          const keepIt = keep ? stuck.pressOf(keep) : null
          const signInAgain = again ? stuck.pressOf(again) : null
          return {
            title: t(
              'chat.botCards.google.connect.whichAccount',
              'Which account should {{bot}} use?',
              { bot: botName }
            ),
            text: signInAgain
              ? t('chat.botCards.google.connect.signedInAs', 'You signed in as {{email}}.', {
                  email: wanted.signedIn
                })
              : t(
                  'chat.botCards.google.connect.orOnComputer',
                  'To use {{email}}, sign in on your computer.',
                  { email: wanted.wanted }
                ),
            problem: stuck.refused ? stuck.problem : null,
            quiet: true,
            actions: [
              keepIt && { label: wanted.signedIn, disabled: stuck.busy, onPress: keepIt },
              signInAgain && { label: wanted.wanted, disabled: stuck.busy, onPress: signInAgain }
            ]
          }
        }
        return {
          title: stuck
            ? t('chat.botCards.google.connect.signIn', 'Sign in to Google')
            : t('chat.botCards.google.connect.finish', 'Sign in to finish'),
          text: signIn ? run.account : onComputer,
          problem: stuck?.problem,
          actions: stuck
            ? stuck.actions.slice(0, 2)
            : [signIn && { label: t('chat.notice.signIn', 'Sign in'), onPress: signIn }],
          children: stuck?.note ? (
            <MobileNativeChatCardNote fontScale={fontScale}>{stuck.note}</MobileNativeChatCardNote>
          ) : stuck ? null : (
            progress
          )
        }
      }
    }
  }

  const shown = faceCard()
  const { sheet: own, children: body, ...asked } = shown ?? { title: settingUp }
  const reopened = changing !== null && face.kind === changing
  // Every step can be left, not just the first.
  const more = view.stop
    ? {
        title: settingUp,
        ...own,
        choices: [
          ...(own?.choices ?? (reopened ? [] : changes)),
          {
            label:
              face.kind === 'path'
                ? t('chat.botCards.google.dontSetUp', 'Don’t set up Google')
                : t('chat.botCards.google.stopSetup', 'Stop setup'),
            destructive: true,
            disabled: busy,
            onPress: send('path', ['not-now'])
          }
        ]
      }
    : own
  const hasSheet = Boolean(
    shown && more && (more.choices.length > 0 || (more.steps?.length ?? 0) > 0)
  )
  const working = face.kind === 'progress' || face.kind === 'stuck'
  return (
    <>
      <MobileNativeChatCard
        {...asked}
        step={face.kind === 'step' ? `step:${face.step}` : face.kind}
        icon={<MobileConnectorLogo source="google" size={CHAT_CARD_ICON} />}
        problem={error ? { tone: 'red', text: error } : asked.problem}
        later={{
          // Put away, the bot's work still goes on.
          label: working ? asked.title : mobileNativeChatSavedForLater(t, 'Google'),
          icon: GOOGLE_LINE_MARK,
          // A choice opened again goes back to the setup as it was.
          ...(reopened ? { folds: false, onClose: () => setChanging(null) } : {})
        }}
        onOpen={hasSheet ? sheet.show : undefined}
        settled={
          shown ? null : face.kind === 'connected' ? (
            <MobileGoogleSetupConnected scope={scope} status={google} />
          ) : (
            <MobileNativeChatSettledLine
              icon={GOOGLE_LINE_MARK}
              label={t('chat.botCards.google.capsule.stopped', 'Google setup stopped')}
              fontScale={fontScale}
            />
          )
        }
        fontScale={fontScale}
      >
        {body}
        {hasSheet ? (
          <MobileComposioCardLink
            label={t('chat.card.moreOptions', 'More options')}
            onPress={sheet.show}
            fontScale={fontScale}
          />
        ) : null}
      </MobileNativeChatCard>
      {hasSheet && more ? <MobileSetupSheet sheet={sheet} {...more} /> : null}
    </>
  )
}
