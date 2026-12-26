import { expect, it } from 'vitest'
import { chatLive } from './bot-chat-tree-rows'

type StatusRow = NonNullable<Parameters<typeof chatLive>[0]>

// Regression: a chat whose reply was long finished kept saying "Replying…" while a command it had started ran on.
it.each<[string, Pick<StatusRow, 'state' | 'workingMode'>, ReturnType<typeof chatLive>]>([
  ['is writing its reply', { state: 'working' }, { live: 'replying' }],
  [
    'only waits on a background command',
    { state: 'working', workingMode: 'monitoring' },
    { live: 'replying', waitsOnBackground: true }
  ]
])('a chat that %s', (_name, status, live) => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: chatLive reads only these status fields.
  expect(chatLive(status as StatusRow)).toEqual(live)
})
