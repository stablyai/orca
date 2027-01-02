// What a move says, on the bot's row and above its message box.
import { getIntlLocale } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { BotRef } from '@/lib/bot-hosts'
import type { BotMoveProgress, BotMoveRun, BotMoveStart } from '#shared/rpc-contract/bot-move-start'
import { botAgentLabel } from '../core/bot-presentation'
import { useMovesBots } from './use-moves-bots'
import { useBotMoveRun } from './bot-move-runs'

type Phase = Extract<BotMoveProgress, { phase: string }>['phase']
type Stayed = Extract<BotMoveProgress, { result: 'stayed' }>
type Moved = Extract<BotMoveProgress, { result: 'moved' }>

export const listed = (names: readonly string[]) =>
  new Intl.ListFormat(getIntlLocale(), { type: 'conjunction' }).format(names)

const NAMES_SHOWN = 3

/** In one line, however many there are. */
function shortlyListed(t: Translate, names: readonly string[]): string {
  const count = names.length - NAMES_SHOWN
  return listed(
    count > 1
      ? [...names.slice(0, NAMES_SHOWN), t('agentPicker.countMore', '{{count}} more', { count })]
      : names
  )
}

export const firstNameOf = (name: string) => name.split(/\s+/)[0]!

/** What a new owner doesn't get of the bot's folder. */
export const botStaysText = (t: Translate, owner: string, names: readonly string[]) =>
  t('bots.move.beOwner.stays', 'Stays with {{owner}}: {{list}}.', {
    owner: firstNameOf(owner),
    list: shortlyListed(t, names)
  })

/** The paired one of the two computers, which is the one that can be out of reach. */
const pairedLabel = (run: BotMoveRun) => (run.from ? run.sourceLabel : run.targetLabel)

function botMoveRowText(t: Translate, run: BotMoveRun): string | null {
  if ('result' in run.progress) {
    // Somebody else's bot says only above its message box why it isn't theirs.
    return run.progress.result === 'stayed' && !run.offer
      ? t('bots.move.row.stopped', 'Couldn’t move')
      : null
  }
  const texts: Record<Phase, () => string> = {
    copying: () =>
      t('bots.move.row.moving', 'Moving to {{computer}}…', { computer: run.targetLabel }),
    moving: () => texts.copying(),
    ending: () => texts.copying(),
    works: () => t('bots.move.row.works', 'Moves when it’s done'),
    asks: () => t('bots.move.row.asks', 'Moves after your answer'),
    message: () => t('bots.move.row.message', 'Moves in a minute'),
    paused: () => t('bots.move.row.paused', 'Resume to move'),
    offline: () =>
      t('bots.move.row.offline', '{{computer}} is offline', { computer: pairedLabel(run) }),
    cloud: () => t('bots.move.row.cloud', 'Waiting for a connection'),
    unknown: () => t('bots.move.row.unknown', 'Checking where it is…')
  }
  return texts[run.progress.phase]()
}

/** What the bot's row says while it moves, or null. */
export function useBotMoveRowText(bot: BotRef): string | null {
  const t = useTranslate()
  const run = useBotMoveRun(bot, useMovesBots())
  return run ? botMoveRowText(t, run) : null
}

export function botMovePhaseText(t: Translate, name: string, run: BotMoveRun, phase: Phase) {
  const texts: Record<Phase, () => string> = {
    copying: () =>
      t('bots.move.line.moving', 'Moving to {{computer}}…', { computer: run.targetLabel }),
    moving: () => texts.copying(),
    ending: () => texts.copying(),
    works: () =>
      t('bots.move.line.works', '{{name}} is still working. It moves when it’s done.', { name }),
    asks: () =>
      t('bots.move.line.asks', '{{name}} is waiting for your answer. It moves after that.', {
        name
      }),
    message: () =>
      t(
        'bots.move.line.message',
        '{{name}} got a message and answers it first. It moves in about a minute.',
        { name }
      ),
    paused: () =>
      t(
        'bots.move.line.paused',
        '{{name}} is paused and has unread messages. Resume it, and it moves when it has read them.',
        { name }
      ),
    offline: () =>
      t('bots.move.line.offline', 'Can’t reach {{computer}}. {{name}} moves when it’s back.', {
        name,
        computer: pairedLabel(run)
      }),
    cloud: () =>
      t('bots.move.line.cloud', 'Can’t reach Orca Cloud. {{name}} moves when it’s back.', {
        name
      }),
    unknown: () =>
      t(
        'bots.move.line.unknown',
        'Can’t tell yet whether {{name}} moved. Orca keeps checking, and {{name}} waits until then.',
        { name }
      )
  }
  return texts[phase]()
}

export const botMovedText = (t: Translate, name: string, { targetLabel }: BotMoveStart) =>
  t('bots.move.done.title', '{{name}} is on {{computer}} now.', { name, computer: targetLabel })

/** What the new computer doesn't have. */
export function botMoveNotes(t: Translate, run: BotMoveStart, { leftOut, left }: Moved): string {
  const changed = [...(left?.files ?? []), ...(left?.records ?? [])]
  return [
    leftOut.length > 0 &&
      (run.offer
        ? botStaysText(t, run.offer.ownerName, leftOut)
        : t('bots.move.done.leftOut', 'Couldn’t come along: {{list}}.', {
            list: listed(leftOut)
          })),
    changed.length > 0 &&
      t('bots.move.done.left', 'Changed in the last moment, so only on {{computer}}: {{list}}.', {
        computer: run.sourceLabel,
        list: listed(changed)
      }),
    left === null &&
      t('bots.move.done.unchecked', 'Orca couldn’t check what changed in the last moment.')
  ]
    .filter(Boolean)
    .join(' ')
}

/** `known`: false where the words don't say what was wrong, so the person can look at the details. */
export function botMoveStayedText(
  t: Translate,
  name: string,
  run: BotMoveRun,
  { reason, detail }: Stayed
): { text: string; known: boolean } {
  const computer = detail === 'target' ? run.targetLabel : run.sourceLabel
  const paired = pairedLabel(run)
  const known = (text: string) => ({ text, known: true })
  switch (reason) {
    case 'disk':
      return known(
        t(
          'bots.move.stopped.disk',
          '{{name}} couldn’t move: {{computer}}’s disk is full. Free some space there, then try again.',
          { name, computer }
        )
      )
    case 'account':
      return known(
        t(
          'bots.move.stopped.account',
          '{{name}} couldn’t move: {{from}} and {{to}} are signed in to different Orca accounts.',
          { name, from: run.sourceLabel, to: run.targetLabel }
        )
      )
    case 'signed-out':
      return known(
        t(
          'bots.move.stopped.signedOut',
          '{{name}} couldn’t move: {{computer}} isn’t signed in to Orca. Sign in there, then try again.',
          { name, computer }
        )
      )
    case 'absent':
      return known(
        t('bots.move.stopped.absent', '{{name}} couldn’t move: its {{file}} is missing.', {
          name,
          file: detail ?? 'SOUL.md'
        })
      )
    case 'unreadable':
      return known(
        t(
          'bots.move.stopped.unreadable',
          '{{name}} couldn’t move. Orca can’t read the file {{file}}.',
          {
            name,
            file: detail ?? ''
          }
        )
      )
    case 'size':
      return known(
        t('bots.move.stopped.size', '{{name}} couldn’t move: its folder is larger than 200 MB.', {
          name
        })
      )
    case 'needs-update':
      return known(
        t(
          'bots.move.stopped.update',
          '{{name}} couldn’t move: update Orca on {{computer}} first.',
          {
            name,
            computer: detail === 'target' ? run.targetLabel : paired
          }
        )
      )
    case 'not-installed':
      return known(
        t(
          'bots.move.stopped.notInstalled',
          '{{name}} couldn’t move: {{agent}} can’t run on {{computer}}. Install or update it there, then try again.',
          { name, agent: botAgentLabel(detail ?? ''), computer: run.targetLabel }
        )
      )
    case 'offline':
      return known(
        t('bots.move.stopped.offline', '{{name}} couldn’t move: {{computer}} didn’t answer.', {
          name,
          computer: paired
        })
      )
    case 'unsupported':
    case 'this-computer-first':
    case 'updating':
    case 'wrong-host':
    case 'task':
    case 'workers':
    case 'mail':
    case 'rewind':
    case 'command':
    case 'no-remote':
    case 'project-missing':
    case 'project-ambiguous':
    case 'merge':
    case 'rebase':
    case 'filter':
    case 'submodule':
    case 'changed':
    case 'git-too-old':
    case 'invalid':
    case 'detached':
    case 'files':
    case 'busy':
    case 'commands':
    case 'agent':
    case 'cancelled':
      return {
        text: t('bots.move.stopped.other', '{{name}} couldn’t move: something went wrong.', {
          name
        }),
        known: false
      }
  }
}
