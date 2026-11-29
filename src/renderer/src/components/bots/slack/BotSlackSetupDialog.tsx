// @protected-copy: drawn inside the security-surface setup dialog
import React, { useEffect, useId, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { SlackIcon } from '@/components/icons/SlackIcon'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { DialogFooter } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { botSlackApps, type Bot } from '../../../../../shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { signedOutHere } from '../bot-host-copy'
import { BOT_SLACK_DESKTOP_ERRORS } from '../../../../../shared/connector-bot-slack-contract'
import { botSlackErrorMessage } from './bot-slack-copy'
import { slackTeamState } from '@/lib/bot-slack-state'
import { botRefKey, useStableBotRef } from '@/lib/bot-hosts'
import { BotSlackPostAs } from './BotSlackPostAs'
import { SlackTryItPreview } from './SlackTryItPreview'
import {
  ConnectorSetupHeader,
  ConnectorWorkspacePicker,
  connectorSetupFor
} from '../connector-connect-parts'
import { SlackOpenAppButton } from './SlackOpenAppButton'
import { SlackConfigTokenForm } from './SlackConfigTokenForm'
import { SlackTeamName } from './SlackWorkspacesSettings'
import { BotHostSignInButton } from '../BotHostSignInButton'
import { ConnectorSetupDialog, useSetupStepAside } from '../connector-setup-surface'
import { useBotSlackSetup } from './use-bot-slack-setup'
import { forgetOpenedSlackPages } from './slack-opened-pages'
import { useSlackHandOffOffer } from './use-slack-hand-off-offer'
import { useBotHostOutage } from '../use-bot-host-outage'
import {
  SlackSetupProblemStep,
  slackSetupProblem,
  useResumeWhenHostReturns
} from './SlackSetupProblem'
import {
  SlackHandOffConfirm,
  SlackHandOffLines,
  SlackHandOffAside,
  SlackHandOffOfferStep
} from './slack-hand-off-parts'
import { SlackApproveStep } from './SlackApproveStep'
import { SlackWaitingStep } from './SlackWaitingStep'
import { useBotHostLabel } from '../use-bot-host-label'
import {
  SlackOneLineIntro,
  SlackReconnectStep,
  slackReconnectOffer,
  slackReconnectTitle
} from './SlackReconnectStep'
import {
  OrcaCloudSignInDialogBody,
  OrcaCloudSignInGate,
  orcaCloudSignInReason
} from '../orca-cloud-sign-in'

const SLACK = { id: 'slack', Icon: SlackIcon } as const

function BotSlackSetupFlow({
  bot,
  teamId,
  account,
  title,
  onClose,
  aside
}: {
  bot: Bot
  teamId: string | undefined
  account: string | null
  /** The dialog's title while setting up; installed says the bot is in Slack. */
  title: string
  onClose: () => void
  aside: ReturnType<typeof useSetupStepAside>
}): React.JSX.Element {
  const t = useTranslate()
  const hostName = useBotHostLabel(bot.hostId)
  const {
    step,
    view,
    retry,
    setUp,
    handOff,
    submitToken,
    pasteToken,
    approve,
    openNewLink,
    copyLink
  } = useBotSlackSetup(bot, teamId, account, aside.stepAside)
  const offer = useSlackHandOffOffer(bot, step)
  const outage = useResumeWhenHostReturns(step, useBotHostOutage(bot.hostId), retry)
  const problem = slackSetupProblem(step, outage)
  // Back from Slack's page in Orca's browser once the install ends, or needs the owner. Stepping aside
  // mounts this flow anew, which checks again before it waits again: that is not an end.
  const settled =
    step.kind === 'installed' ||
    step.kind === 'uncertain' ||
    step.kind === 'failed' ||
    step.kind === 'token' ||
    step.kind === 'expired' ||
    step.kind === 'other-user'
  const { away, comeBack } = aside
  useEffect(() => {
    if (away && settled) {
      comeBack()
    }
  }, [away, settled, comeBack])
  const ownEmail = useAppStore((state) => state.orcaProfileAuthStatus?.cloud?.email ?? null)
  const [checkedSlack, setCheckedSlack] = useState(false)
  // The token form instead of this computer's offered sign-in: chosen, or already in use when the
  // offer arrives, so a late offer never takes away a token being typed (it shows above the form).
  const [anotherWay, setAnotherWay] = useState<false | 'chosen' | 'in-use'>(false)
  const checkboxId = useId()

  // This computer's sign-in lapsed while open: the same ask, then setup again. A server's failed
  // step signs in that server instead.
  if (step.kind === 'failed' && signedOutHere(step, hostName)) {
    return (
      <OrcaCloudSignInDialogBody
        title={title}
        reason={orcaCloudSignInReason('slack')}
        onCancel={onClose}
        onSignedIn={retry}
      />
    )
  }
  const installed = step.kind === 'installed'
  const installedState =
    installed && view.status === 'ready' && view.account === account
      ? slackTeamState(view.slack, step.teamId)
      : null
  // A lapsed token: this desktop's own one first, for the one workspace it lapsed in.
  const reconnecting = step.kind === 'token' && step.reconnect
  const reconnectOffer = reconnecting ? slackReconnectOffer(offer, hostName) : null
  const intro = installed ? '' : connectorSetupFor(bot, hostName)
  // Progressive disclosure: until installed, the header names only the bot; how to ask waits for Done.
  const header = (
    <ConnectorSetupHeader
      connector={SLACK}
      title={
        installed
          ? t('bots.slack.setup.isIn', '{{name}} is in Slack', { name: bot.name })
          : reconnecting
            ? slackReconnectTitle(t, reconnectOffer ? hostName : null, step.unsure === true)
            : title
      }
      intro={intro}
      line={
        installedState?.state === 'installed' ? (
          t('bots.slack.connection.installedBy', 'installed by {{installer}}', {
            installer: installedState.installerName ?? installedState.installerUserId
          })
        ) : reconnecting ? (
          <SlackOneLineIntro text={intro} />
        ) : undefined
      }
      done={installed}
    />
  )
  const problemStep = problem ? (
    <SlackSetupProblemStep
      problem={problem}
      botName={bot.name}
      hostName={hostName}
      onClose={onClose}
      onNewLink={(newLinkTeam) => void setUp(newLinkTeam)}
      onOpenNewLink={
        bot.hostId === LOCAL_EXECUTION_HOST_ID
          ? undefined
          : (newLinkTeam) => void openNewLink(newLinkTeam)
      }
      onReplaceToken={pasteToken}
    />
  ) : null
  const body = ((): React.JSX.Element | null => {
    switch (step.kind) {
      case 'checking':
      case 'setting-up': {
        const status = (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            {step.kind === 'checking'
              ? t('bots.slack.setup.checking', 'Checking Slack…')
              : t('bots.slack.setup.settingUp', 'Setting up your Slack app…')}
          </p>
        )
        return step.kind === 'setting-up' && step.handOff && ownEmail && hostName ? (
          <div className="space-y-4">
            <SlackHandOffConfirm email={ownEmail} host={hostName} />
            {status}
          </div>
        ) : (
          status
        )
      }
      case 'pick':
        return (
          <ConnectorWorkspacePicker
            prompt={t('bots.slack.setup.pick', 'Choose a Slack workspace.')}
            workspaces={step.teamIds.map((pickTeamId) => ({
              key: pickTeamId,
              icon: <SlackIcon />,
              label: <SlackTeamName hostId={bot.hostId} teamId={pickTeamId} />,
              onPick: () => void setUp(pickTeamId)
            }))}
            another={
              <Button variant="ghost" onClick={() => pasteToken()}>
                {t('bots.slack.setup.another', 'Connect another workspace')}
              </Button>
            }
          />
        )
      case 'token':
        return step.reconnect ? (
          <SlackReconnectStep
            bot={bot}
            hostName={hostName}
            offer={reconnectOffer}
            mine={step.mine === true}
            unsure={step.unsure === true}
            ownEmail={ownEmail}
            error={step.error}
            onUse={(useTeamId) => void handOff(useTeamId)}
            onSubmit={(token) => void submitToken(token)}
            onCancel={onClose}
          />
        ) : offer && offer.teamIds.length === 1 && !anotherWay ? (
          <SlackHandOffOfferStep
            teamId={offer.teamIds[0]}
            onUse={(useTeamId) => void handOff(useTeamId)}
            onAnotherWay={() => setAnotherWay('chosen')}
          />
        ) : (
          <div onFocus={() => setAnotherWay((way) => way || 'in-use')}>
            <SlackConfigTokenForm
              hostId={bot.hostId}
              aside={
                offer && offer.teamIds.length > 1 ? (
                  <SlackHandOffLines
                    email={offer.email}
                    teamIds={offer.teamIds}
                    onUse={(useTeamId) => void handOff(useTeamId)}
                  />
                ) : offer && anotherWay === 'in-use' ? (
                  <SlackHandOffAside
                    teamId={offer.teamIds[0]}
                    onUse={(useTeamId) => void handOff(useTeamId)}
                  />
                ) : null
              }
              submitLabel={t('bots.slack.setup.create', 'Create Slack app')}
              busy={false}
              error={step.error}
              onSubmit={(token) => void submitToken(token)}
            />
          </div>
        )
      case 'ready':
        return (
          <SlackApproveStep
            hostName={hostName}
            link={step.link}
            copied={false}
            onOpen={approve}
            onCopy={copyLink}
            onNewLink={() => void setUp(step.teamId)}
          />
        )
      case 'waiting':
        // A paired computer's link copied for another device: the same step, waiting on Slack.
        if (bot.hostId !== LOCAL_EXECUTION_HOST_ID && step.copied) {
          return (
            <SlackApproveStep
              hostName={hostName}
              link={step.link}
              copied
              onOpen={approve}
              onCopy={copyLink}
              onNewLink={() => void setUp(step.teamId)}
            />
          )
        }
        return (
          <SlackWaitingStep
            botName={bot.name}
            hostName={hostName}
            link={step.link}
            copied={step.copied}
            onCopy={copyLink}
            onClose={onClose}
            onInstallAgain={() => void setUp(step.teamId)}
          />
        )
      case 'expired':
      case 'other-user':
        return problemStep
      case 'uncertain':
        return (
          <div className="space-y-4">
            <p className="text-sm">
              {t(
                'bots.slack.setup.uncertain',
                'Slack may have created an app named {{name}} that Orca cannot use. Delete it in Slack app settings if it is there, then set up again.',
                { name: bot.name }
              )}
            </p>
            <div className="flex items-center gap-2">
              <Checkbox
                id={checkboxId}
                checked={checkedSlack}
                onCheckedChange={(checked) => setCheckedSlack(checked === true)}
              />
              <Label htmlFor={checkboxId}>
                {t(
                  'bots.slack.setup.uncertainChecked',
                  'I checked Slack: there is no such app, or I deleted it'
                )}
              </Label>
            </div>
            <DialogFooter>
              <Button disabled={!checkedSlack} onClick={() => void setUp(step.teamId)}>
                {t('bots.slack.setup.again', 'Set up again')}
              </Button>
            </DialogFooter>
          </div>
        )
      case 'installed':
        // Who can ask is edited later in the Slack connector's settings (BotSlackCard), not here.
        // Slack applies the pick at once when this link completed the first install.
        return (
          <div className="space-y-4">
            <SlackTryItPreview
              bot={bot}
              asker={
                installedState?.state === 'installed' ? installedState.installerName : undefined
              }
            />
            {installedState?.state === 'installed' ? (
              <BotSlackPostAs bot={bot} slack={installedState} setupState={step.setupState} />
            ) : null}
            <DialogFooter>
              <SlackOpenAppButton bot={bot} slack={installedState} onOpenedInOrca={onClose} />
              <Button autoFocus onClick={onClose}>
                {t('bots.slack.setup.done', 'Done')}
              </Button>
            </DialogFooter>
          </div>
        )
      case 'failed':
        if (problemStep) {
          return problemStep
        }
        return (
          <div className="space-y-4">
            <p className="text-sm text-destructive">{botSlackErrorMessage(step.code, hostName)}</p>
            <DialogFooter>
              <Button variant="ghost" onClick={onClose}>
                {t('bots.slack.setup.close', 'Close')}
              </Button>
              {/* Retrying cannot sign anyone in; send them where they can. */}
              {step.code === BOT_SLACK_DESKTOP_ERRORS.signedOut ? (
                <BotHostSignInButton bot={bot} onClose={onClose} />
              ) : (
                <Button onClick={() => void retry()}>
                  {t('bots.slack.setup.retry', 'Try again')}
                </Button>
              )}
            </DialogFooter>
          </div>
        )
    }
  })()
  return (
    <>
      {header}
      {body}
    </>
  )
}

/** "Add connector → Slack" for one bot: the first bot in a workspace pastes a token, later ones are one click. */
export function BotSlackSetupDialog({
  bot,
  teamId,
  open,
  onOpenChange
}: {
  bot: Bot
  /** A workspace the bot is already in; none adds it to Slack, or to another workspace. */
  teamId?: string
  open: boolean
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const close = (): void => onOpenChange(false)
  const ref = useStableBotRef(bot)
  const account = useAppStore((state) =>
    bot.hostId === LOCAL_EXECUTION_HOST_ID
      ? (state.orcaProfileAuthStatus?.cloud?.userId ?? null)
      : bot.hostId
  )
  // A new open of the dialog is a fresh attempt, which opens Slack's page again.
  useEffect(() => () => forgetOpenedSlackPages(ref), [open, ref])
  const title =
    teamId === undefined && botSlackApps(bot).length > 0
      ? t('bots.slack.setup.connectAnother', 'Connect another Slack workspace')
      : t('bots.slack.setup.connect', 'Connect Slack')
  // Away while Slack's page is in Orca's browser; the flow says when to come back.
  const aside = useSetupStepAside()
  return (
    <ConnectorSetupDialog
      open={open}
      onOpenChange={onOpenChange}
      aside={aside}
      connector={SLACK}
      service="Slack"
      botName={bot.name}
      waiting
    >
      <OrcaCloudSignInGate
        hostId={bot.hostId}
        title={title}
        reason={orcaCloudSignInReason('slack')}
        onCancel={close}
      >
        <BotSlackSetupFlow
          key={JSON.stringify([botRefKey(ref), teamId, account])}
          bot={bot}
          teamId={teamId}
          account={account}
          title={title}
          onClose={close}
          aside={aside}
        />
      </OrcaCloudSignInGate>
    </ConnectorSetupDialog>
  )
}
