// How `orca telegram` prints each verb's answer. The host already made names one plain line.
import type {
  TelegramCheckResult,
  TelegramFindResult,
  TelegramPostResult,
  TelegramRefView
} from '../../shared/telegram-actions-contract'

export const line = ({ ref, label }: TelegramRefView) => `${ref}  ${label}`

export const formatTelegramPost = (result: TelegramPostResult): string =>
  [
    `Posted: ${line(result)}`,
    ...(result.more ?? []).map((ref) => `  and: ${ref}`),
    ...(result.files ?? []).map(({ name, ref }) => `  file: ${ref}  ${name}`),
    ...(result.note ? [result.note] : [])
  ].join('\n')

export function formatTelegramCheck({ bots, target, access }: TelegramCheckResult): string {
  const links = bots.map((bot) =>
    [
      `@${bot.username}: ${bot.connected ? 'connected' : 'not connected'}; receiving: ${bot.pollState}; claimed by its owner: ${bot.claimed ? 'yes' : 'no'}`,
      ...(bot.problem ? [bot.problem] : [])
    ].join('\n')
  )
  return [
    ...links,
    ...(target ? [line(target)] : []),
    ...(access
      ? [
          `Telegram knows this chat: ${access.reachable ? 'yes' : 'no'}${access.type ? ` (${access.type}${access.forum ? ' with topics' : ''})` : ''}`,
          ...(access.problem ? [access.problem] : [])
        ]
      : [])
  ].join('\n')
}

export const formatTelegramFind = ({ matches, note }: TelegramFindResult): string =>
  [
    ...(matches.length > 0
      ? matches.map((match) =>
          match.allowed ? line(match) : `${line(match)} · can't post: not on Who can ask`
        )
      : ['No matches.']),
    ...(note ? [note] : [])
  ].join('\n')
