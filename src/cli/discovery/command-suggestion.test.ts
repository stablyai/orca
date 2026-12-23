import { expect, it } from 'vitest'
import { COMMAND_SPECS } from '../specs'
import { suggestCommands } from './command-suggestion'

it('only suggests deleting a bot chat for a close typo of delete', () => {
  const suggest = (verb: string) => suggestCommands(COMMAND_SPECS, ['bot', 'chats', verb])
  expect(suggest('relate')).not.toContain('bot chats delete')
  expect(suggest('delet')).toContain('bot chats delete')
})
