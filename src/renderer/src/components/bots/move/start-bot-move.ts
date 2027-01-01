import { toast } from 'sonner'
import { getIntlLocale } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { BotMoveStart } from '#shared/rpc-contract/bot-move-start'
import { runBotMove } from './bot-move-runs'

export const listed = (names: readonly string[]) =>
  new Intl.ListFormat(getIntlLocale(), { type: 'conjunction' }).format(names)

/** Starts a move and says in this window how it went. Why a bot stayed is said above its message box. */
export async function startBotMove(t: Translate, name: string, params: BotMoveStart) {
  const end = await runBotMove(params)
  if (end.result !== 'moved') {
    return
  }
  const left = [...(end.left?.files ?? []), ...(end.left?.records ?? [])]
  const notes = [
    end.leftOut.length > 0 &&
      t('bots.move.done.leftOut', 'Couldn’t come along: {{list}}.', { list: listed(end.leftOut) }),
    left.length > 0 &&
      t('bots.move.done.left', 'Changed in the last moment, so only on {{computer}}: {{list}}.', {
        computer: params.sourceLabel,
        list: listed(left)
      })
  ]
  toast.success(
    t('bots.move.done.title', '{{name}} is on {{computer}} now.', {
      name,
      computer: params.targetLabel
    }),
    { description: notes.filter(Boolean).join(' ') || undefined }
  )
}
