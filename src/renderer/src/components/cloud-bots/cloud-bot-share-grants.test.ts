import { describe, expect, it } from 'vitest'
import type { GrantInput, GrantView } from '../../../../shared/cloud-bots/cloud-bots-wire'
import { cloudBotSharing, withoutPerson, withPeople, withTeam } from './cloud-bot-share-grants'

const USER_A = 'user_aaaaaaaa'
const USER_B = 'user_bbbbbbbb'

function view(
  kind: 'org_role' | 'user',
  ref: string,
  capability: GrantView['capability'],
  name?: string
): GrantView {
  return {
    grantId: `grant_${kind}_${ref}_${capability}`,
    principal: { kind, ref },
    capability,
    grantedByUserId: USER_A,
    createdAt: 1,
    ...(name ? { name } : {})
  }
}

const teamDefault = [view('org_role', 'member', 'ask'), view('org_role', 'member', 'inspect')]

describe('cloud bot sharing from grants', () => {
  it('reads the default set as everyone on the team, nobody added', () => {
    const sharing = cloudBotSharing(teamDefault)
    expect(sharing.team).toBe(true)
    expect(sharing.people).toEqual([])
    expect(sharing.inputs).toHaveLength(2)
  })

  it('lists each person once, with the name the server sent', () => {
    const sharing = cloudBotSharing([
      view('user', USER_B, 'ask'),
      view('user', USER_B, 'inspect', 'Bea'),
      view('user', USER_A, 'configure', 'Al')
    ])
    expect(sharing.team).toBe(false)
    expect(sharing.people).toEqual([
      { userId: USER_B, name: 'Bea' },
      { userId: USER_A, name: 'Al' }
    ])
  })

  it('is read-only when a grant cannot be sent back as read', () => {
    const odd = { ...view('org_role', 'member', 'ask'), capability: 'unknown' as const }
    expect(cloudBotSharing([...teamDefault, odd]).inputs).toBeNull()
  })
})

describe('cloud bot sharing edits', () => {
  const inputs: GrantInput[] = cloudBotSharing(teamDefault).inputs ?? []

  it('turning the team off keeps team admins able to ask', () => {
    const off = withTeam(inputs, false)
    expect(off).toEqual([
      { principal: { kind: 'org_role', ref: 'admin' }, capability: 'ask' },
      { principal: { kind: 'org_role', ref: 'admin' }, capability: 'inspect' }
    ])
  })

  it('turning the team on adds ask and inspect once', () => {
    expect(withTeam(withTeam(inputs, false), true)).toHaveLength(4)
    expect(withTeam(inputs, true)).toEqual(inputs)
  })

  it('adds people with ask and inspect and removes all of their own grants', () => {
    const added = withPeople(inputs, [USER_B, USER_B])
    expect(added).toHaveLength(4)
    const configured: GrantInput[] = [
      ...added,
      { principal: { kind: 'user', ref: USER_B }, capability: 'configure' }
    ]
    expect(withoutPerson(configured, USER_B)).toEqual(inputs)
  })
})
