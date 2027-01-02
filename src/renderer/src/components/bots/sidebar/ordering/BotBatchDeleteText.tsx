// What Delete says for several bots: one text for all of them.
import type React from 'react'
import { DialogDescription } from '@/components/ui/dialog'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { recomputeOn } from '@/lib/recompute-on'
import { useHostAgentCatalogRevision } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import { agentCopiesText } from '#shared/bots/deletion/bot-delete-copy'
import type { Bot } from '#shared/bot-types'
import { joinSentences } from '#shared/text/sentence-joining'
import { botAgentLabel } from '../../core/bot-presentation'
import { botDeleteComputerLine, BotDeleteComputerRow } from '../../core/BotDeleteComputer'
import { deleteQuestionText, type BotToDelete } from '../../core/use-delete-bot'

type Translate = ReturnType<typeof useTranslate>

function namesText(t: Translate, all: readonly string[]): string {
  const names = all.slice(0, 5).join(', ')
  const count = all.length - 5
  return count > 0
    ? t('bots.batchMenu.andMore', '{{names}} and {{count}} more', { names, count })
    : names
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

function questionText(t: Translate, asked: readonly BotToDelete[]): string {
  if (asked.length === 1) {
    return deleteQuestionText(t, asked[0])
  }
  const count = asked.length
  const plans = asked.flatMap(({ plan }) => plan ?? [])
  const shared = plans.some((plan) => plan.shared)
  const changed = asked.some(({ again }) => again)
    ? t('bots.batchMenu.changed', "Something changed, so these bots weren't deleted yet.")
    : ''
  if (plans.length < count) {
    return joinSentences([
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
  const locale = useIntlLocale()
  const byHost = Map.groupBy(asked, ({ bot }) => bot.hostId)
  const singleHostId = byHost.size === 1 ? asked[0]?.bot.hostId : undefined
  const { revision, statuses } = useHostAgentCatalogRevision(singleHostId)
  const namesOf = (some: readonly BotToDelete[]) =>
    namesText(
      t,
      some.map(({ bot }) => bot.name)
    )
  const bodyText = recomputeOn([revision, statuses], () => {
    const agentLabels = [
      ...new Set(
        asked.flatMap(({ bot, plan }) =>
          (plan?.agentsKeepingCopies ?? []).map((agent) =>
            botAgentLabel(agent, bot.hostId, singleHostId ? statuses : undefined)
          )
        )
      )
    ].sort()
    const copies =
      asked.length > 1
        ? agentCopiesText(t, agentLabels, (labels) =>
            new Intl.ListFormat(locale, { type: 'conjunction' }).format(labels)
          )
        : ''
    return joinSentences([questionText(t, asked), copies])
  })
  return (
    <DialogDescription asChild>
      <div className="space-y-2 break-words">
        {/* Up to the title's own gap. */}
        {botDeleteComputerLine(
          asked.map(({ bot }) => bot),
          '-mt-2.5 pb-1'
        )}
        {soFar ? <p>{deletedSoFarText(t, soFar)}</p> : null}
        {byHost.size > 1 ? (
          <div className="grid grid-cols-[fit-content(50%)_1fr] gap-x-1.5">
            {[...byHost].map(([hostId, bots]) => (
              <BotDeleteComputerRow key={hostId} hostId={hostId} names={namesOf(bots)} />
            ))}
          </div>
        ) : asked.length > 1 ? (
          <p>{namesOf(asked)}</p>
        ) : null}
        <p>{bodyText}</p>
      </div>
    </DialogDescription>
  )
}
