// What Delete says for several bots: those that go the same way share one text, however many they are.
import type React from 'react'
import { DialogDescription } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { agentCopiesText } from '#shared/bots/deletion/bot-delete-copy'
import type { BotDeletePlan } from '#shared/bots/deletion/bot-delete-plan'
import { groupedBy } from '#shared/collections/grouped-by'
import { joinSentences } from '#shared/text/sentence-joining'
import { botAgentLabel } from '../../core/bot-presentation'
import { deleteQuestionText, type BotToDelete } from '../../core/use-delete-bot'

type Translate = ReturnType<typeof useTranslate>

function namesText(t: Translate, all: readonly string[]): string {
  const names = all.slice(0, 5).join(', ')
  const count = all.length - 5
  return count > 0
    ? t('bots.batchMenu.andMore', '{{names}} and {{count}} more', { names, count })
    : names
}

/** Which bots are gone and which are not, after some of them could not be deleted. */
export function deletedSoFarText(
  t: Translate,
  deleted: readonly string[],
  kept: readonly string[]
): string {
  return t('bots.batchMenu.deletedSoFar', 'Deleted: {{deleted}}. Not deleted: {{kept}}.', {
    deleted: namesText(t, deleted),
    kept: namesText(t, kept)
  })
}

function manyFoldersText(t: Translate, folder: BotDeletePlan['folder']): string {
  switch (folder) {
    case 'trash':
      return t('bots.batchMenu.trash', 'Their folders, with soul and memory, move to the Trash.')
    case 'recycle-bin':
      return t(
        'bots.batchMenu.recycleBin',
        'Their folders, with soul and memory, move to the Recycle Bin.'
      )
    case 'no-trash':
      return t(
        'bots.batchMenu.noTrash',
        'Their folders, with soul and memory, stay: that computer has no Trash.'
      )
    case 'in-use':
      return t('bots.batchMenu.inUse', 'Their folders stay: a project or workspace is inside.')
    case 'not-its-own':
      return t(
        'bots.batchMenu.notTheirOwn',
        "Their folders stay: they may not be only these bots'."
      )
    case 'gone':
      return ''
  }
}

function groupText(t: Translate, group: readonly BotToDelete[]): string {
  const [first] = group
  if (group.length === 1 || !first.plan) {
    const plan = first.plan && { ...first.plan, agentsKeepingCopies: [] }
    return deleteQuestionText(t, { ...first, plan })
  }
  return joinSentences([
    first.plan.shared
      ? t(
          'bots.batchMenu.chatsShared',
          "All their chats are deleted for good, also those of people they're shared with."
        )
      : t('bots.batchMenu.chats', 'Their chats are deleted for good.'),
    manyFoldersText(t, first.plan.folder)
  ])
}

export function BotBatchDeleteText({
  asked,
  deleted
}: {
  asked: readonly BotToDelete[]
  /** Those already gone when the person is asked again about the rest. */
  deleted: readonly string[]
}): React.JSX.Element {
  const t = useTranslate()
  // A bot asked about again, or on a host that keeps everything, has words of its own.
  const groups = groupedBy(asked, ({ bot, plan, again }) =>
    plan && !again ? `${plan.shared} ${plan.folder}` : `${bot.hostId}:${bot.id}`
  )
  const agents = [...new Set(asked.flatMap(({ plan }) => plan?.agentsKeepingCopies ?? []))].sort()
  const names = (entries: readonly BotToDelete[]) => entries.map(({ bot }) => bot.name)
  return (
    <DialogDescription asChild>
      <div className="scrollbar-sleek max-h-60 space-y-2 overflow-y-auto">
        {deleted.length > 0 ? <p>{deletedSoFarText(t, deleted, names(asked))}</p> : null}
        <ul className="space-y-2">
          {[...groups].map(([key, group]) => (
            <li key={key}>
              <span className="font-medium text-foreground">{namesText(t, names(group))}:</span>{' '}
              {groupText(t, group)}
            </li>
          ))}
        </ul>
        {agents.length > 0 ? <p>{agentCopiesText(t, agents, botAgentLabel)}</p> : null}
      </div>
    </DialogDescription>
  )
}
