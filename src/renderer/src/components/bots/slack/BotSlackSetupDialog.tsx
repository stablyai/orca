// @protected-copy: drawn inside the security-surface setup dialog
import React, { useEffect, useState } from 'react'
import { SlackIcon } from '@/components/icons/SlackIcon'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { toast } from 'sonner'
import { signedOutHere } from '@/lib/host-copy/bot-host-copy'
import { BOT_SLACK_DESKTOP_ERRORS } from '#shared/connector-bot-slack-contract'
import { SLACK_APP_LIMIT, slackOrcaWorkspace } from '#shared/bots/slack-orca-setup'
import { botSlackErrorMessage } from './bot-slack-copy'
import { slackTeamState } from '@/lib/bots/connectors/bot-slack-state'
import { focusOpenedBrowserLink } from '@/lib/browser/navigation/browser-link-focus'
import { connectorBrowserChoices } from '@/lib/bots/connectors/connector-page-browser-policy'
import { ConnectorPageBrowserPicker } from '../connectors/ConnectorPageBrowserPicker'
import { SlackTryItPreview } from './SlackTryItPreview'
import {
  ConnectorSetupHeader,
  ConnectorWorkspacePicker,
  connectorSetupFor
} from '../connectors/connector-connect-parts'
import { SlackOpenAppButton } from './SlackOpenAppButton'
import { BotSlackPostAs } from './BotSlackPostAs'
import { SlackOwnerRow } from './SlackOwnerRow'
import { SlackConfigTokenForm } from './SlackConfigTokenForm'
import { SlackTeamName } from './SlackWorkspacesSettings'
import { BotHostSignInButton } from '../hosts/BotHostSignInButton'
import { useBotSlackSetup } from './use-bot-slack-setup'
import { useSlackHandOffOffer } from './use-slack-hand-off-offer'
import { useBotHostOutage } from '../connectors/use-bot-host-outage'
import {
  SlackSetupProblemStep,
  slackSetupProblem,
  useResumeWhenHostReturns
} from './SlackSetupProblem'
import { SlackHandOffLines, SlackHandOffAside, SlackHandOffOfferStep } from './slack-hand-off-parts'
import { SlackApproveStep } from './SlackApproveStep'
import { SlackAdminStep, SlackConnectOnlyButton, SlackOrcaStep } from './SlackOrcaStep'
import { SlackSetupPrepare } from './SlackSetupPrepare'
import { SlackSetupProgress } from './SlackSetupProgress'
import { SlackUncertainStep } from './SlackUncertainStep'
import { SlackWaitingStep } from './SlackWaitingStep'
import { useBotHostLabel } from '../hosts/use-bot-host-label'
import {
  SlackSetupDialogSurface,
  useSlackSetupTitle,
  type SlackSetupDialogProps,
  type SlackSetupFlowProps
} from './SlackSetupDialogSurface'
import {
  SlackOneLineIntro,
  SlackReconnectStep,
  slackReconnectOffer,
  slackReconnectTitle
} from './SlackReconnectStep'
import { OrcaCloudSignInDialogBody, orcaCloudSignInReason } from '../connectors/orca-cloud-sign-in'

const SLACK = { id: 'slack', Icon: SlackIcon } as const

function BotSlackSetupFlow({
  bot,
  teamId,
  onClose,
  aside,
  tokenBrowser,
  forgetTokenDraft,
  onUnsavedChange
}: SlackSetupFlowProps): React.JSX.Element {
  const t = useTranslate()
  const hostName = useBotHostLabel(bot.hostId)
  const setup = useBotSlackSetup(bot, teamId, aside.stepAside, tokenBrowser.draft !== undefined)
  const { step, view, retry, setUp, pasteToken, desktopTeamNames } = setup
  const title = useSlackSetupTitle(bot, teamId, view)
  const handOff = (teamId: string): Promise<void> => {
    forgetTokenDraft()
    return setup.handOff(teamId)
  }
  const submitToken = (token: string): void => {
    forgetTokenDraft()
    void setup.submitToken(token)
  }
  const { approved } = setup
  // The clipboard refused the last copy: the field's button offers Copy link again, not Copied.
  const [copyFailed, setCopyFailed] = useState(false)
  const copyLink = async (byHand?: boolean): Promise<void> => {
    const copied = await setup.copyLink(byHand)
    if (copied === null) {
      return
    }
    setCopyFailed(!copied)
    if (!copied) {
      toast.error(
        t(
          'bots.slack.approve.copyFailed',
          'Couldn’t copy the link. Copy it from the field instead.'
        )
      )
    }
  }
  const approve = (url: string, autoFocus = false): React.JSX.Element => (
    <ConnectorPageBrowserPicker
      bot={bot}
      url={url}
      service="Slack"
      label={t('bots.slack.setup.approve', 'Approve in Slack')}
      choices={connectorBrowserChoices('cloud', { hostId: bot.hostId })}
      autoFocus={autoFocus}
      onOpened={(destination, page) => {
        approved(destination)
        if (page) {
          requestAnimationFrame(() => focusOpenedBrowserLink(page))
        }
      }}
      onBeforeOpen={(destination, opening, cancel) => {
        if (destination === 'local') {
          return tokenBrowser.onLocalBrowserOpen?.(opening, cancel)
        }
      }}
      onCopyLink={() => void copyLink()}
    />
  )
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
    step.kind === 'prepare' ||
    step.kind === 'admin' ||
    step.kind === 'expired' ||
    step.kind === 'other-user'
  const { away, comeBack } = aside
  useEffect(() => {
    if (away && settled) {
      comeBack()
    }
  }, [away, settled, comeBack])
  const ownEmail = useAppStoreKey('orcaProfileAuthStatus', (auth) => auth?.cloud?.email) ?? null
  // The token form instead of this computer's offered sign-in: chosen, or already in use when the
  // offer arrives, so a late offer never takes away a token being typed (it shows above the form).
  const [anotherWay, setAnotherWay] = useState<false | 'chosen' | 'in-use'>(
    tokenBrowser.draft === undefined ? false : 'in-use'
  )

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
  const orcaTeamName = (id: string): string | undefined =>
    view.status === 'ready' ? slackOrcaWorkspace(view.slack, id)?.teamName : undefined
  const limit = step.kind === 'failed' ? step.limit : undefined
  const installed = step.kind === 'installed'
  const installedState =
    installed && view.status === 'ready' ? slackTeamState(view.slack, step.teamId) : null
  // A lapsed token: this desktop's own one first, for the one workspace it lapsed in.
  const reconnecting = step.kind === 'token' && step.reconnect
  const reconnectOffer = reconnecting ? slackReconnectOffer(offer, hostName) : null
  const intro = installed ? '' : connectorSetupFor(bot, hostName)
  // Never a raw Slack user ID: with no installer name, the header simply has no installed-by line.
  const installerName =
    installedState?.state === 'installed' ? installedState.installerName?.trim() : undefined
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
        installerName ? (
          t('bots.slack.connection.installedBy', 'installed by {{installer}}', {
            installer: installerName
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
      onReplaceToken={pasteToken}
    />
  ) : null
  const body = ((): React.JSX.Element | null => {
    switch (step.kind) {
      case 'checking':
      case 'setting-up':
      case 'adding':
        return (
          <SlackSetupProgress
            adding={step.kind === 'adding' ? bot.name : undefined}
            checking={step.kind === 'checking'}
            handOff={step.kind === 'setting-up' && step.handOff === true}
            email={ownEmail}
            hostName={hostName}
          />
        )
      case 'pick':
        return (
          <ConnectorWorkspacePicker
            prompt={t('bots.slack.setup.pick', 'Choose a Slack workspace.')}
            workspaces={step.teamIds.map((pickTeamId) => ({
              key: pickTeamId,
              icon: <SlackIcon />,
              label:
                orcaTeamName(pickTeamId) ??
                (step.sharedAccountId ? (
                  (desktopTeamNames.get(pickTeamId) ?? pickTeamId)
                ) : (
                  <SlackTeamName hostId={bot.hostId} teamId={pickTeamId} />
                )),
              onPick: () => void setUp(pickTeamId, step.sharedAccountId)
            }))}
            another={
              <Button variant="ghost" onClick={() => pasteToken()}>
                {t('bots.slack.setup.another', 'Connect another workspace')}
              </Button>
            }
          />
        )
      case 'prepare':
        return (
          <SlackSetupPrepare
            update={step.update}
            ownApproval={step.ownApproval ? bot.name : undefined}
            onContinue={() => void (step.handOff ? handOff(step.teamId) : setUp(step.teamId))}
            onClose={onClose}
          />
        )
      case 'token':
        return step.reconnect ? (
          <SlackReconnectStep
            hostName={hostName}
            offer={reconnectOffer}
            mine={step.mine === true}
            unsure={step.unsure === true}
            ownEmail={ownEmail}
            error={step.error}
            onUse={(useTeamId) => void handOff(useTeamId)}
            onSubmit={submitToken}
            onUnsavedChange={onUnsavedChange}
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
              browser={tokenBrowser}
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
              onSubmit={submitToken}
              onUnsavedChange={onUnsavedChange}
            />
          </div>
        )
      case 'orca':
        return (
          <SlackOrcaStep
            botName={bot.name}
            step={step}
            onContinue={setup.continueInSlack}
            onOnly={() => void setup.connectOnly(step.teamId)}
          />
        )
      case 'admin':
        return <SlackAdminStep botName={bot.name} step={step} onSetUp={setUp} onClose={onClose} />
      case 'ready':
        return (
          <SlackApproveStep
            hostName={hostName}
            link={step.link}
            copied={false}
            openAction={approve(step.link.authorizeUrl, true)}
            onCopy={copyLink}
            onNewLink={() => void setUp(step.teamId)}
          />
        )
      case 'waiting':
        // A link copied for another device: the same step, waiting on Slack.
        if (step.copied && step.link) {
          return (
            <SlackApproveStep
              hostName={hostName}
              link={step.link}
              copied
              copyFailed={copyFailed}
              openAction={approve(step.link.authorizeUrl, true)}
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
            openAction={!aside.away && step.link ? approve(step.link.authorizeUrl) : undefined}
            onCopy={copyLink}
            onClose={onClose}
            onInstallAgain={() => void setUp(step.teamId)}
          />
        )
      case 'expired':
      case 'other-user':
        return problemStep
      case 'uncertain':
        return <SlackUncertainStep botName={bot.name} onAgain={() => void setUp(step.teamId)} />
      case 'installed':
        // Who can ask is edited later in the Slack connector's settings (BotSlackCard), not here.
        // Post as stays: this install's link applies the pick at once, later it needs Slack's approval.
        return (
          <div className="space-y-4">
            <SlackTryItPreview
              bot={bot}
              asker={
                installedState?.state === 'installed' ? installedState.installerName : undefined
              }
            />
            {installedState?.state === 'installed' ? (
              <div className="divide-y divide-border rounded-lg border border-border bg-background empty:hidden">
                {installedState.needsOwner ? (
                  <SlackOwnerRow bot={bot} slack={installedState} onLink={onClose} />
                ) : null}
                <BotSlackPostAs
                  bot={bot}
                  slack={installedState}
                  setupState={step.setupState}
                  className="p-3"
                />
              </div>
            ) : null}
            <DialogFooter>
              <SlackOpenAppButton bot={bot} slack={installedState} />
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
            <p className={cn('text-sm', step.detail !== SLACK_APP_LIMIT && 'text-destructive')}>
              {botSlackErrorMessage(step, hostName)}
            </p>
            <DialogFooter className={limit ? 'items-center' : undefined}>
              {limit ? (
                <SlackConnectOnlyButton
                  botName={bot.name}
                  onClick={() => void setup.connectOnly(limit.teamId, limit.sharedAccountId)}
                />
              ) : null}
              <Button variant="ghost" onClick={onClose}>
                {t('bots.slack.setup.close', 'Close')}
              </Button>
              {/* Retrying cannot sign anyone in; send them where they can. */}
              {step.code === BOT_SLACK_DESKTOP_ERRORS.signedOut ? (
                <BotHostSignInButton bot={bot} onClose={onClose} />
              ) : (
                <Button
                  onClick={() =>
                    // The app is made by now, so starting over would lose the workspace.
                    void (limit && step.detail === SLACK_APP_LIMIT
                      ? setUp(limit.teamId, limit.sharedAccountId)
                      : retry())
                  }
                >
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

export function BotSlackSetupDialog(props: SlackSetupDialogProps): React.JSX.Element {
  return <SlackSetupDialogSurface {...props} Flow={BotSlackSetupFlow} />
}
