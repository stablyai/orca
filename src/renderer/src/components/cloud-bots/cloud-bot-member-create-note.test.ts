import { describe, expect, it } from 'vitest'
import type { OrcaOrgMember } from '../../../../shared/orca-profiles/orca-profiles'
import { teamAdminNames } from './CloudBotMemberCreateNote'

const member = (
  email: string,
  role: OrcaOrgMember['role'],
  displayName?: string
): OrcaOrgMember => ({
  userId: email,
  email,
  role,
  ...(displayName ? { displayName } : {})
})

describe('who a member is told to ask for a cloud bot', () => {
  it('names owners first, then admins, never members, at most three', () => {
    const names = teamAdminNames([
      member('m@example.com', 'member', 'Mo'),
      member('a1@example.com', 'admin', 'Ana'),
      member('o@example.com', 'owner', 'Oli'),
      member('a2@example.com', 'admin'),
      member('a3@example.com', 'admin', 'Ari')
    ])
    expect(names).toEqual(['Oli', 'Ana', 'a2@example.com'])
  })
})
