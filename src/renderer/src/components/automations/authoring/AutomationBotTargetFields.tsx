import { useId } from 'react'
import { MessageSquare } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import type { AutomationBotTarget } from '../../../../../shared/automations/automation-definition'
import { botLarkApps, type Bot } from '../../../../../shared/bot-types'
import {
  chooseLarkProactiveApp,
  larkProactiveAppName
} from '../../../../../shared/lark/lark-proactive-app'
import { useBotLark } from '@/lib/bot-lark-state'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { AUTOMATION_EDITOR_SECTION_LABEL_CLASS, Field } from '../automation-page-parts'
import { botResultsPlace } from '../../../../../shared/automation-bot-target'
import {
  botResultsToChoice,
  botResultsToOf,
  withBotResultsPlace,
  type BotResultsToChoice
} from '../../../../../shared/automations/bot-automation-target-edit'
import { botTargetChatTitle } from './automation-bot-runs-in-chat'

type AutomationBotTargetFieldsProps = {
  target: AutomationBotTarget
  bot: Pick<Bot, 'name' | 'hostId' | 'slack' | 'linear' | 'larkApps' | 'preferredLarkAppId'> | null
  /** Only Slack, GitHub or Linear events start it, so each run has a thread to answer in. */
  hasEventThread: boolean
  /** This computer's Orca Cloud binds an event's run to its thread. */
  threadReplies: boolean
  /** Shown after Runs in, which decides whether a run can pick its own agent. */
  agentField?: React.ReactNode
  onChange: (target: AutomationBotTarget) => void
}

const RUNS_IN_SAVED_CHAT = 'saved-chat'

/** Where a bot automation's runs happen and where their results go. */
export function AutomationBotTargetFields({
  target,
  bot,
  hasEventThread,
  threadReplies,
  agentField,
  onChange
}: AutomationBotTargetFieldsProps): React.JSX.Element {
  const t = useTranslate()
  const threadReady = threadReplies && hasEventThread && target.runsIn === 'new'
  const botName = bot?.name ?? ''
  const chatLabel = t('automations.botTarget.chat', "{{name}}'s Chat", { name: botName })
  const choice = botResultsToChoice(target.resultsTo)
  const hasFeishu = bot ? botLarkApps(bot).length > 0 : false
  // The host's own status for the app this would post through: only it can say "unpaired".
  const liveLark = useBotLark(bot?.hostId ?? LOCAL_EXECUTION_HOST_ID, hasFeishu)
  // Which app would actually send: the bot's preferred one, its only one, or nothing yet.
  const feishuChoice = bot ? chooseLarkProactiveApp(bot) : null
  const feishuApp =
    feishuChoice?.ok === true
      ? (botLarkApps(bot!).find((app) => app.appId === feishuChoice.appId) ?? null)
      : null
  // The item stays short enough for the editor sidebar; the line under it names the app in full.
  const feishuAppLabel = feishuApp
    ? feishuApp.botName?.trim() || feishuApp.tenantName?.trim() || botName
    : null
  const feishuPreferred = feishuChoice?.ok === true && feishuChoice.via === 'preferred'
  const feishuRefusal = feishuChoice?.ok === false ? feishuChoice.refusal : null
  // No preferred app, or a preferred one that is gone: the destination cannot be delivered to, so a
  // new task may not pick it. A task already saved on it keeps showing it, with the reason.
  const feishuNeedsChoice = feishuRefusal === 'app_ambiguous'
  const feishuStale = feishuRefusal === 'preferred_app_unavailable'
  const feishuBlocked = feishuNeedsChoice || feishuStale
  const feishuLive =
    feishuChoice?.ok === true && liveLark.status === 'ready'
      ? (liveLark.lark.apps.find((entry) => entry.appId === feishuChoice.appId) ?? null)
      : null
  // Explicitly unpaired on the host: say so instead of claiming the result can post. A record that
  // simply lacks owner metadata is not evidence, since older links were written without it.
  const feishuNeedsPairing = feishuLive !== null && !feishuLive.ownerOpenId
  const posted = typeof target.resultsTo === 'object' ? target.resultsTo : null
  // A place someone types; the Feishu DM is the bot's paired owner, never named.
  const namedPlace = posted && (choice === 'channel' || choice === 'linear') ? posted : null
  const reactId = useId()
  const runsInLabel = t('automations.botTarget.runsIn', 'Runs in')
  const resultsToLabel = t('automations.botTarget.resultsTo', 'Send results to')
  return (
    <div className="flex flex-col gap-4">
      <Field labelClassName={AUTOMATION_EDITOR_SECTION_LABEL_CLASS} label={runsInLabel}>
        <Select
          value={target.chat ? RUNS_IN_SAVED_CHAT : target.runsIn}
          onValueChange={(next: AutomationBotTarget['runsIn'] | typeof RUNS_IN_SAVED_CHAT) => {
            if (next !== RUNS_IN_SAVED_CHAT) {
              // A run in a chat stays on that chat's agent, so its own agent goes.
              const { agentSetup, ...rest } = target
              onChange({
                ...rest,
                runsIn: next,
                chat: undefined,
                ...(next === 'new' && agentSetup ? { agentSetup } : {})
              })
            }
          }}
        >
          <SelectTrigger aria-label={runsInLabel} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" side="bottom" align="start" sideOffset={4}>
            <SelectItem value="new">
              {t('automations.botTarget.runsInNew', 'A new conversation each time')}
            </SelectItem>
            <SelectItem value="chat">{chatLabel}</SelectItem>
            {/* A chat named with --runs-in chat:<id>; only the CLI picks one, so it is offered only once saved. */}
            {target.chat ? (
              <SelectItem value={RUNS_IN_SAVED_CHAT}>{botTargetChatTitle(target.chat)}</SelectItem>
            ) : null}
          </SelectContent>
        </Select>
      </Field>
      {agentField}
      <Field labelClassName={AUTOMATION_EDITOR_SECTION_LABEL_CLASS} label={resultsToLabel}>
        <Select
          value={choice}
          onValueChange={(next: BotResultsToChoice) =>
            onChange({ ...target, resultsTo: botResultsToOf(next) })
          }
        >
          <SelectTrigger aria-label={resultsToLabel} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" side="bottom" align="start" sideOffset={4}>
            <SelectItem value="chat">
              <MessageSquare className="size-3.5" />
              {chatLabel}
            </SelectItem>
            {/* A thread answer needs its own conversation each run, and an event that has a thread. */}
            <SelectItem value="thread" disabled={!threadReady && choice !== 'thread'}>
              {threadReady
                ? t('automations.botTarget.resultsToThread', "The event's thread")
                : threadReplies
                  ? t(
                      'automations.botTarget.resultsToThreadNeedsEvents',
                      "The event's thread (only events, new conversation)"
                    )
                  : t(
                      'automations.botTarget.resultsToThreadUnsupported',
                      "The event's thread (Orca Cloud doesn't support this yet)"
                    )}
            </SelectItem>
            {/* A channel post goes through the bot's Slack app, so it needs one. */}
            <SelectItem value="channel" disabled={!bot?.slack && choice !== 'channel'}>
              {bot?.slack
                ? t('automations.botTarget.resultsToChannel', 'A channel')
                : t(
                    'automations.botTarget.resultsToChannelNeedsSlack',
                    'A channel (connect Slack first)'
                  )}
            </SelectItem>
            {/* A comment goes through Orca's Linear app, so the bot must be on Linear. */}
            <SelectItem value="linear" disabled={!bot?.linear && choice !== 'linear'}>
              {bot?.linear
                ? t('automations.botTarget.resultsToLinear', 'A Linear issue')
                : t(
                    'automations.botTarget.resultsToLinearNeedsLinear',
                    'A Linear issue (connect Linear first)'
                  )}
            </SelectItem>
            {/* A proactive DM goes through the bot's own Feishu / Lark app, and only to its owner. */}
            <SelectItem
              value="feishu"
              disabled={(!hasFeishu || feishuBlocked) && choice !== 'feishu'}
            >
              {!hasFeishu
                ? t(
                    'automations.botTarget.resultsToFeishuNeedsFeishu',
                    'Your Feishu DM (connect Feishu / Lark first)'
                  )
                : feishuStale
                  ? t(
                      'automations.botTarget.resultsToFeishuAppGone',
                      'Your Feishu DM (app disconnected)'
                    )
                  : feishuNeedsChoice
                    ? t(
                        'automations.botTarget.resultsToFeishuNeedsApp',
                        'Your Feishu DM (no preferred app)'
                      )
                    : feishuAppLabel
                      ? t('automations.botTarget.resultsToFeishuApp', 'Your Feishu DM · {{app}}', {
                          app: feishuAppLabel
                        })
                      : t('automations.botTarget.resultsToFeishu', 'Your Feishu DM')}
            </SelectItem>
            <SelectItem value="none">
              {t('automations.botTarget.resultsToNone', 'Nowhere')}
            </SelectItem>
          </SelectContent>
        </Select>
        {choice === 'feishu' && (feishuApp || feishuBlocked) ? (
          <p className="text-xs leading-5 text-muted-foreground" data-testid="feishu-app-hint">
            {feishuApp
              ? feishuNeedsPairing
                ? t(
                    'automations.botTarget.resultsToFeishuSendsNeedsPairing',
                    'Sends through {{app}}, but that app has no paired owner yet: message it from the owner’s Feishu account and send the pairing code.',
                    { app: larkProactiveAppName(feishuApp, botName) }
                  )
                : t(
                    feishuPreferred
                      ? 'automations.botTarget.resultsToFeishuSendsPreferred'
                      : 'automations.botTarget.resultsToFeishuSends',
                    feishuPreferred
                      ? 'Sends through {{app}} — this bot’s preferred app.'
                      : 'Sends through {{app}}.',
                    { app: larkProactiveAppName(feishuApp, botName) }
                  )
              : feishuStale
                ? t(
                    'automations.botTarget.resultsToFeishuAppGoneHint',
                    'The preferred Feishu / Lark app is disconnected, so this can’t be posted. Choose a preferred app for {{bot}} in Settings, Bots, Connectors.',
                    { bot: botName }
                  )
                : t(
                    'automations.botTarget.resultsToFeishuChooseApp',
                    'Choose a preferred Feishu / Lark app for {{bot}} in Settings, Bots, Connectors, so this knows which app sends.',
                    { bot: botName }
                  )}
          </p>
        ) : feishuBlocked && hasFeishu ? (
          // No app to send with, and this task is not on that destination yet: say so before a person
          // picks it, and where the setting lives.
          <p className="text-xs leading-5 text-muted-foreground" data-testid="feishu-app-hint">
            {feishuStale
              ? t(
                  'automations.botTarget.resultsToFeishuAppGoneHint',
                  'The preferred Feishu / Lark app is disconnected, so this can’t be posted. Choose a preferred app for {{bot}} in Settings, Bots, Connectors.',
                  { bot: botName }
                )
              : t(
                  'automations.botTarget.resultsToFeishuChooseApp',
                  'Choose a preferred Feishu / Lark app for {{bot}} in Settings, Bots, Connectors, so this knows which app sends.',
                  { bot: botName }
                )}
          </p>
        ) : null}
        {namedPlace ? (
          <Input
            value={botResultsPlace(namedPlace)}
            placeholder={
              choice === 'channel'
                ? t('automations.botTarget.channelPlaceholder', '#channel or a Slack link')
                : t(
                    'automations.botTarget.linearIssuePlaceholder',
                    'Issue key (e.g. ENG-123) or a Linear link'
                  )
            }
            aria-label={
              choice === 'channel'
                ? t('automations.botTarget.channelLabel', 'Channel')
                : t('automations.botTarget.linearIssueLabel', 'Linear issue')
            }
            onChange={(event) =>
              onChange({
                ...target,
                resultsTo: withBotResultsPlace(namedPlace, event.target.value)
              })
            }
          />
        ) : null}
        {/* A run in the Chat itself already left its result there for the bot. */}
        {choice === 'chat' && target.runsIn === 'new' ? (
          <div className="mt-1 flex items-start justify-between gap-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <label htmlFor={reactId} className="text-sm">
                {t('automations.botTarget.letBotReact', 'Let {{name}} react', {
                  name: botName
                })}
              </label>
              <p className="text-xs text-muted-foreground">
                {t(
                  'automations.botTarget.letBotReactHelp',
                  'Each result starts a turn so {{name}} can act on it.',
                  { name: botName }
                )}
              </p>
            </div>
            <Switch
              id={reactId}
              checked={target.letBotReact === true}
              onCheckedChange={(letBotReact) => onChange({ ...target, letBotReact })}
            />
          </div>
        ) : null}
      </Field>
    </div>
  )
}
