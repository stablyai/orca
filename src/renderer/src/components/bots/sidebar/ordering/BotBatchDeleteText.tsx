// What Delete says for several bots: one text for all of them.
import type React from 'react'
import { DialogDescription } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { agentCopiesText } from '#shared/bots/deletion/bot-delete-copy'
import type { Bot } from '#shared/bot-types'
import { joinSentences } from '#shared/text/sentence-joining'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStore } from '@/store'
import { useShallow } from '@/store/shallow'
import { botAgentNames } from '../../core/bot-presentation'
import { deleteQuestionText, type BotToDelete } from '../../core/use-delete-bot'
import { selectBotComputerLabel } from '@/components/bots/hosts/use-bot-host-label'

type Translate = ReturnType<typeof useTranslate>

function namesText(t: Translate, all: readonly string[]): string {
  const names = all.slice(0, 5).join(', ')
  const count = all.length - 5
  return count > 0
    ? t('bots.batchMenu.andMore', '{{names}} and {{count}} more', { names, count })
    : names
}

/** The computer a bot runs on, or null when that is this computer. */
function botComputerLabel(bot: Bot): string | null {
  return selectBotComputerLabel(useAppStore.getState(), bot.hostId)
}

/** The one computer the whole batch runs on, when it shares a non-local one. */
export function batchComputerTitle(asked: readonly BotToDelete[]): string | null {
  const hostIds = new Set(asked.map(({ bot }) => bot.hostId))
  if (hostIds.size !== 1) {
    return null
  }
  return botComputerLabel(asked[0].bot)
}

/** Names every bot with its computer whenever the batch is not all on this computer. */
function botComputersText(
  t: Translate,
  asked: readonly BotToDelete[],
  computers: readonly (string | null)[]
): string {
  if (computers.every((computer) => computer === null)) {
    return ''
  }
  const state = useAppStore.getState()
  const labels = asked.map(
    ({ bot }, index) =>
      computers[index] ?? selectExecutionHostDisplayLabel(state, bot.hostId, { t })
  )
  // Two different computers can share a display label; name the host id then.
  const hostsByLabel = new Map<string, Set<string>>()
  asked.forEach(({ bot }, index) => {
    const hosts = hostsByLabel.get(labels[index]) ?? new Set<string>()
    hosts.add(bot.hostId)
    hostsByLabel.set(labels[index], hosts)
  })
  const names = asked.map(({ bot }, index) => {
    const label = labels[index]
    const ambiguous = (hostsByLabel.get(label)?.size ?? 0) > 1
    return t('bots.batchMenu.botOnComputer', '{{name}} on {{computer}}', {
      name: bot.name,
      computer: ambiguous ? `${label} (${bot.hostId})` : label
    })
  })
  return t('bots.batchMenu.botsOnComputers', 'Bots to delete: {{names}}.', {
    names: names.join(', ')
  })
}

export type BotDeleteOutcomes = Map<Bot, 'deleted' | 'kept' | 'unclear'>

/** Says what became of all of them, after some could not be deleted. */
export function deletedSoFarText(t: Translate, outcomes: BotDeleteOutcomes): string {
  const named = (which: 'deleted' | 'kept' | 'unclear') =>
    [...outcomes].flatMap(([bot, outcome]) => (outcome === which ? bot.name : []))
  const [deleted, kept, unclear] = [named('deleted'), named('kept'), named('unclear')]
  return joinSentences([
    deleted.length > 0
      ? t('bots.batchMenu.deleted', 'Deleted: {{names}}.', { names: namesText(t, deleted) })
      : '',
    kept.length > 0
      ? t('bots.batchMenu.notDeleted', 'Not deleted: {{names}}.', { names: namesText(t, kept) })
      : '',
    unclear.length > 0
      ? t('bots.batchMenu.unclear', "Couldn't confirm that {{names}} were deleted.", {
          names: namesText(t, unclear),
          count: unclear.length,
          defaultValue_one: "Couldn't confirm that {{names}} was deleted."
        })
      : ''
  ])
}

/** The shortest sentence that is true for all of them; a null plan is an older host, which keeps all files. */
function filesText(t: Translate, asked: readonly BotToDelete[]): string {
  const places = new Set(asked.map(({ plan }) => plan?.folder ?? 'in-use'))
  places.delete('gone')
  const [trash, recycleBin] = [places.delete('trash'), places.delete('recycle-bin')]
  if (places.size > 0) {
    if (trash || recycleBin) {
      return t('bots.batchMenu.someFilesStay', 'Some of their files stay where they are.')
    }
    const oneHost = new Set(asked.map(({ bot }) => bot.hostId)).size === 1
    return oneHost && places.size === 1 && places.has('no-trash')
      ? t('bots.batchMenu.noTrash', 'Their files stay on that computer.')
      : t('bots.batchMenu.filesStay', 'Their files stay where they are.')
  }
  if (trash && recycleBin) {
    return t('bots.batchMenu.bothBins', 'Their files move to the Trash or Recycle Bin.')
  }
  if (recycleBin) {
    return t('bots.batchMenu.recycleBin', 'Their files move to the Recycle Bin.')
  }
  return trash ? t('bots.batchMenu.trash', 'Their files move to the Trash.') : ''
}

function questionText(
  t: Translate,
  asked: readonly BotToDelete[],
  computers: readonly (string | null)[]
): string {
  if (asked.length === 1) {
    return joinSentences([botComputersText(t, asked, computers), deleteQuestionText(t, asked[0])])
  }
  const count = asked.length
  const plans = asked.flatMap(({ plan }) => plan ?? [])
  const shared = plans.some((plan) => plan.shared)
  const changed = asked.some(({ again }) => again)
    ? t('bots.batchMenu.changed', "Something changed, so these bots weren't deleted yet.")
    : ''
  if (plans.length < count) {
    return joinSentences([
      botComputersText(t, asked, computers),
      changed,
      t('bots.batchMenu.botsOnly', 'This permanently deletes these {{count}} bots.', {
        count,
        defaultValue_one: 'This permanently deletes this bot.'
      }),
      ...(plans.length === 0
        ? [t('bots.batchMenu.olderStay', 'Their chats and files stay.')]
        : [
            shared
              ? t(
                  'bots.batchMenu.olderExceptShared',
                  "Everyone's chats with them go too, except on computers with an older Orca."
                )
              : t(
                  'bots.batchMenu.olderExcept',
                  'Their chats go too, except on computers with an older Orca.'
                ),
            filesText(t, asked)
          ])
    ])
  }
  return joinSentences([
    botComputersText(t, asked, computers),
    changed,
    shared
      ? t(
          'bots.batchMenu.chatsShared',
          "This permanently deletes these {{count}} bots and everyone's chats with them.",
          {
            count,
            defaultValue_one: "This permanently deletes this bot and everyone's chats with it."
          }
        )
      : t(
          'bots.batchMenu.chats',
          'This permanently deletes these {{count}} bots and all their chats.',
          { count, defaultValue_one: 'This permanently deletes this bot and all its chats.' }
        ),
    filesText(t, asked)
  ])
}

export function BotBatchDeleteText({
  asked,
  soFar
}: {
  asked: readonly BotToDelete[]
  /** What became of all of them, when the person is asked again about some. */
  soFar: BotDeleteOutcomes | null
}): React.JSX.Element {
  const t = useTranslate()
  const computers = useAppStore(
    useShallow((state) => asked.map(({ bot }) => selectBotComputerLabel(state, bot.hostId)))
  )
  const names = asked.map(({ bot }) => bot.name)
  // Only the text for one bot has its name, and not for one on an older Orca.
  const named = asked.length === 1 && asked[0].plan !== null
  const agents = [...new Set(asked.flatMap(({ plan }) => plan?.agentsKeepingCopies ?? []))].sort()
  const copies = asked.length > 1 ? agentCopiesText(t, agents, botAgentNames) : ''
  return (
    <DialogDescription asChild>
      <div className="space-y-2 break-words">
        {soFar ? <p>{deletedSoFarText(t, soFar)}</p> : null}
        {named ? null : <p>{namesText(t, names)}</p>}
        <p>{joinSentences([questionText(t, asked, computers), copies])}</p>
      </div>
    </DialogDescription>
  )
}
