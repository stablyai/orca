// Asks before a bot moves, and starts it.
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { botTarget, ownBotHost } from '@/lib/bot-hosts'
import { readComputerName } from '@/runtime/hosts/display/computer-name'
import type { Bot } from '#shared/bot-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { botToolTitle } from '#shared/bots/tools/bot-tool-labels'
import { botAgentLabel } from '../core/bot-presentation'
import type { BotMoveComputer } from './bot-move-computers'
import type { BotMoveNeeds } from './bot-move-needs'
import { listed } from './bot-move-words'
import { startBotMove } from './start-bot-move'

function botMoveQuestionText(
  t: Translate,
  bot: Pick<Bot, 'name' | 'agent' | 'hostMcpServers'>,
  [source, computer]: [string, string],
  { apps, copiesGoogle, tools, programs, agent, unchecked }: BotMoveNeeds
): string {
  const { name } = bot
  const agentName = botAgentLabel(bot.agent)
  const names = [
    ...apps,
    ...(tools.length > 1
      ? [t('bots.move.ask.tools', '{{count}} tools', { count: tools.length })]
      : tools.map(botToolTitle))
  ]
  return [
    copiesGoogle
      ? t(
          'bots.move.ask.comesAlongGoogle',
          '{{name}}’s chats, memory, automations and a copy of its Google sign-in come along.',
          { name }
        )
      : t('bots.move.ask.comesAlong', '{{name}}’s chats, memory and automations come along.', {
          name
        }),
    names.length > 0 &&
      t('bots.move.ask.signIn', 'You’ll sign in to {{apps}} again.', { apps: listed(names) }),
    agent === 'missing' &&
      t(
        'bots.move.ask.agentMissing',
        'It can’t work there until you install {{agent}} on {{computer}}.',
        { agent: agentName, computer }
      ),
    agent === 'signed-out' &&
      t(
        'bots.move.ask.agentSignedOut',
        'It can’t work there until you sign in to {{agent}} on {{computer}}.',
        { agent: agentName, computer }
      ),
    programs.length > 0 &&
      t(
        'bots.move.ask.programs',
        'Its tools need programs that aren’t on {{computer}}: {{list}}.',
        {
          computer,
          list: listed(programs)
        }
      ),
    bot.hostMcpServers &&
      t('bots.move.ask.hostTools', 'The tools that it uses from {{computer}} stay there.', {
        computer: source
      }),
    unchecked &&
      t(
        'bots.move.ask.unchecked',
        'Orca couldn’t check everything, so something may be missing on {{computer}}.',
        { computer }
      )
  ]
    .filter(Boolean)
    .join(' ')
}

/** Bots being asked about, so a second click asks nothing. */
const underWay = new Set<string>()

type Confirm = ReturnType<typeof useConfirmationDialog>

async function askAndMove(
  t: Translate,
  confirm: Confirm,
  bot: Bot,
  { environmentId, installationId }: BotMoveComputer
): Promise<void> {
  const from = botTarget(bot)
  const to: RuntimeClientTarget = environmentId
    ? { kind: 'environment', environmentId }
    : ownBotHost().target
  const [needs, sourceLabel, targetLabel] = await Promise.all([
    import('./bot-move-needs').then((needs) => needs.readBotMoveNeeds(bot, from, to)),
    readComputerName(from),
    readComputerName(to)
  ])
  const confirmed = await confirm({
    title: t('bots.move.ask.title', 'Move {{name}} to {{computer}}?', {
      name: bot.name,
      computer: targetLabel
    }),
    description: botMoveQuestionText(t, bot, [sourceLabel, targetLabel], needs),
    confirmLabel: t('bots.move.ask.confirm', 'Move')
  })
  if (confirmed) {
    void startBotMove(t, bot.name, {
      botId: bot.id,
      from: from.kind === 'environment' ? from.environmentId : null,
      to: environmentId,
      installationId,
      sourceLabel,
      targetLabel
    })
  }
}

export function useMoveBot(): (bot: Bot, computer: BotMoveComputer) => Promise<void> {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  return async (bot, computer) => {
    if (underWay.has(bot.id)) {
      return
    }
    underWay.add(bot.id)
    await askAndMove(t, confirm, bot, computer).finally(() => underWay.delete(bot.id))
  }
}
