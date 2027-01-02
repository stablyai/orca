// An app the bot has as a tool, as a row of its connectors. Orca holds the sign-in of an app added
// now, whichever agent the bot runs; an older one's is held by the bot's agent's CLI.
import React, { useContext, useState } from 'react'
import { Pencil } from 'lucide-react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { Bot } from '../../../../../shared/bot-types'
import { botAgentLabel } from '../core/bot-presentation'
import { recomputeOn } from '@/lib/recompute-on'
import { useHostAgentCatalogRevision } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import { botToolSubtitle, botToolTitle } from '../../../../../shared/bots/tools/bot-tool-labels'
import { botToolErrorMessage, removeBotTool } from '../tools/bot-tools-client'
import { useBotToolSignInAction } from '../tools/bot-tool-sign-in-action'
import { retryToolsFor } from '../tools/bot-tool-reads'
import {
  BotConnectorDetails,
  BotConnectorRowFrame,
  type BotConnectorFix
} from '../connectors/BotConnectorRow'
import { ConnectorPageBrowserPicker } from '../connectors/ConnectorPageBrowserPicker'
import type { BotConnectorTitle } from '../connectors/bot-connector-titles'
import { BotToolFinishSignIn } from '../tools/BotToolFinishSignIn'
import { BotToolKeyEntry, useBotToolKeyFix } from '../tools/BotToolKeyEntry'
import { AddBotToolDialog } from '../tools/AddBotToolDialog'
import {
  BotConnectorRowKey,
  botConnectorRowKey,
  followBotConnectorPage
} from '@/lib/bots/settings/bot-connector-page'
import type { BotToolApp } from './bot-tool-apps'
import { BotToolLogo } from './BotToolLogo'
import { botMcpAppLine } from '../../../../../shared/bots/connectors/bot-app-lines'
import {
  botToolAppEntryKey,
  botToolAppSignsIn
} from '../../../../../shared/bots/connectors/bot-connector-entries'
import {
  botToolProblemOwnWords,
  botToolProblemText,
  maySetUpBotTools
} from '../../../../../shared/bot-tools'

export function BotToolAppRow({
  bot,
  entry,
  title,
  defaultOpen
}: {
  bot: Bot
  entry: BotToolApp
  /** The row's title from the bot's connector list; see botConnectorTitles. */
  title?: BotConnectorTitle
  defaultOpen?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const { tool, app, problem } = entry
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState(false)
  const rowKey = useContext(BotConnectorRowKey)
  const { revision, statuses } = useHostAgentCatalogRevision(bot.hostId)
  const agentLabel = recomputeOn([revision, statuses], () =>
    botAgentLabel(bot.agent, bot.hostId, statuses)
  )
  const name = app?.name ?? botToolTitle(tool.name)
  const line = app ? botMcpAppLine(app, t) : botToolSubtitle(tool)
  const run = (action: () => Promise<unknown>): void => {
    setBusy(true)
    void action()
      .catch((error: unknown) => toast.error(botToolErrorMessage(error)))
      .finally(() => setBusy(false))
  }
  const remove = async (): Promise<void> => {
    const confirmed = await confirm({
      title: t('bots.toolApp.removeTitle', 'Remove {{app}}?', { app: name }),
      description: t(
        'bots.toolApp.removeNote',
        '{{bot}} can no longer use {{app}}. You can add it again any time.',
        { bot: bot.name, app: name }
      ),
      confirmLabel: t('bots.toolApp.remove', 'Remove'),
      confirmVariant: 'destructive'
    })
    if (confirmed) {
      run(() => removeBotTool(bot, tool.name))
    }
  }
  const checkAgain: BotConnectorFix = {
    label: t('bots.toolApp.checkAgain', 'Check again'),
    onClick: () => retryToolsFor(bot),
    disabled: busy
  }
  const owned = tool.signIn
  const signsIn = botToolAppSignsIn(entry)
  const signInAction = useBotToolSignInAction(bot, tool, problem)
  const { started } = signInAction
  const keyFix = useBotToolKeyFix(bot, tool, busy)
  const problemText = botToolProblemText(problem, t)
  // Orca's own sentence is the row's line; the mono body is for host text only.
  const reasonLine =
    problem?.kind === 'failed' && botToolProblemOwnWords(problem) ? problemText : undefined
  const signInPicker =
    !keyFix && signInAction.action?.choices ? (
      <ConnectorPageBrowserPicker
        bot={bot}
        service={name}
        label={signInAction.action.label}
        choices={signInAction.action.choices}
        onChoose={signInAction.action.run}
        size="xs"
        className="relative w-auto"
        disabled={busy || signInAction.action.busy}
      />
    ) : null
  const face: { line: string; fix: BotConnectorFix | null } = keyFix
    ? keyFix
    : signInAction.line
      ? {
          line: signInAction.line,
          fix:
            signInAction.action && !signInPicker
              ? {
                  label: signInAction.action.label,
                  onClick: () => signInAction.action?.run(),
                  disabled: busy || signInAction.action.busy,
                  opensRow: true
                }
              : null
        }
      : problem?.kind === 'failed'
        ? { line: reasonLine || t('bots.toolApp.wontStart', 'Won’t start'), fix: checkAgain }
        : problem?.kind === 'unconfirmed' && problem.detail
          ? { line: t('bots.toolApp.unconfirmed', 'Not confirmed'), fix: checkAgain }
          : {
              line:
                !problem && signsIn && app?.signIn === 'browser'
                  ? t('bots.toolApp.signedIn', 'Signed in')
                  : line,
              fix: null
            }
  return (
    <BotConnectorRowFrame
      icon={null}
      logo={<BotToolLogo name={tool.name} detail={tool.detail} serverIcon={tool.serverIcon} />}
      name={title ?? name}
      description={face.line}
      status={null}
      checking={!owned && !keyFix && problem?.kind === 'unconfirmed' && !problem.detail}
      fix={face.fix}
      trailing={signInPicker}
      wrapDescription={face.line === reasonLine}
      defaultOpen={defaultOpen === true || started}
      actions={{
        ...(!maySetUpBotTools(bot)
          ? {}
          : {
              extra: [
                {
                  key: 'edit',
                  label: t('settings.bots.edit', 'Edit'),
                  icon: <Pencil />,
                  onClick: () => setEditing(true),
                  disabled: busy
                }
              ]
            }),
        link:
          (owned ? owned.state !== 'signed-in' : problem?.kind === 'sign-in') || !signsIn
            ? null
            : {
                label: t('bots.toolApp.signInAgain', 'Sign in again'),
                onClick: signInAction.signIn
              },
        remove: {
          label: t('bots.toolApp.removeNamed', 'Remove {{app}}', { app: name }),
          onSelect: () => void remove(),
          disabled: busy
        }
      }}
    >
      <AddBotToolDialog
        bot={bot}
        name={tool.name}
        open={editing}
        onOpenChange={setEditing}
        onSaved={(saved) => {
          setEditing(false)
          // A rename changes the row's key; its page follows so it doesn't fall back to the list.
          if (rowKey !== null && saved.name !== tool.name) {
            followBotConnectorPage(rowKey, botConnectorRowKey(bot, botToolAppEntryKey(saved.name)))
          }
        }}
      />
      <BotConnectorDetails
        rows={[
          ...(app ? [{ label: t('bots.toolApp.uses', 'Uses'), value: botMcpAppLine(app, t) }] : []),
          {
            label: t('bots.toolApp.address', 'Address'),
            value: <span className="font-mono break-all">{tool.detail}</span>
          },
          {
            label: t('bots.toolApp.people', 'People'),
            value: t('bots.toolApp.peopleNote', 'Anyone who can ask {{bot}} can use it', {
              bot: bot.name
            })
          },
          ...(!signsIn
            ? []
            : [
                {
                  label: t('bots.toolApp.signInLabel', 'Sign-in'),
                  value: owned
                    ? t('bots.toolApp.signInOrca', 'Works with Claude and Codex')
                    : problem?.kind === 'sign-in'
                      ? t('bots.toolApp.signInMissing', '{{agent}} isn’t signed in', {
                          agent: agentLabel
                        })
                      : t('bots.toolApp.signInHeld', 'Held by {{agent}}', {
                          agent: agentLabel
                        })
                }
              ])
        ]}
      />
      {keyFix?.entering ? (
        <BotToolKeyEntry bot={bot} name={tool.name} onClose={keyFix.close} />
      ) : null}
      {signInAction.pasteBack ? <BotToolFinishSignIn bot={bot} name={tool.name} openAgain /> : null}
      {!owned && !keyFix && problemText && !botToolProblemOwnWords(problem) ? (
        <p
          className={cn(
            'mt-2 text-xs leading-5 text-muted-foreground',
            problem?.kind !== 'unconfirmed' && 'font-mono'
          )}
        >
          {problemText}
        </p>
      ) : null}
    </BotConnectorRowFrame>
  )
}
