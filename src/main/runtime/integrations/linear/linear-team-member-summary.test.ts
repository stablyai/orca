import { expect, it } from 'vitest'
import { linearTeamMemberSummary } from './runtime-linear-read-commands'

it('keeps a member name and email so an agent can match a real name, not just a nickname', () => {
  expect(
    linearTeamMemberSummary({
      id: 'user-1',
      displayName: 'chrono',
      name: 'Jon Avery',
      email: 'jon@example.test',
      avatarUrl: 'https://x/a.png'
    })
  ).toEqual({
    id: 'user-1',
    displayName: 'chrono',
    name: 'Jon Avery',
    email: 'jon@example.test',
    avatarUrl: 'https://x/a.png'
  })
})
