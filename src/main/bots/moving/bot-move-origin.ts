import type { Bot } from '#shared/bot-types'

/** What a moved bot is made with beside bots.create's own input: its settings, paused and moving. */
export type BotMoveOrigin = Partial<
  Pick<
    Bot,
    | 'paused'
    | 'move'
    | 'firstRun'
    | 'members'
    | 'notifications'
    | 'slackMirror'
    | 'lookAround'
    | 'tidyUp'
    | 'itemsStale'
    | 'codeWork'
    | 'questions'
  >
>
