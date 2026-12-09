import { expect, it } from 'vitest'
import {
  readMobileNativeChatDraftText,
  readMobileNativeChatPickedSkills
} from '../drafts/mobile-native-chat-draft-store'
import { returnMobileNativeChatMessageToComposer } from './mobile-native-chat-message-hand-back'

it('a returned message brings back the skills it was sent with, so its resend carries them', () => {
  const skills = [{ name: 'lint', path: '/skills/lint/SKILL.md' }]
  returnMobileNativeChatMessageToComposer(
    'host:session',
    'rewound-user-1',
    [{ type: 'text', text: '$lint the changed files' }],
    skills
  )
  expect(readMobileNativeChatDraftText('host:session')).toBe('$lint the changed files')
  expect(readMobileNativeChatPickedSkills('host:session')).toEqual(skills)
})
