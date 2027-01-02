import { describe, expect, it } from 'vitest'
import type { GitHubAssignableUser } from '#shared/github/pull-requests/pull-request-types'
import { filterReviewerCandidates } from './reviewer-candidate-search'

function user(login: string, name: string | null = null): GitHubAssignableUser {
  return { login, name, avatarUrl: '' }
}

describe('filterReviewerCandidates', () => {
  it('ranks exact full-name matches ahead of 20 looser multi-word matches while preserving provider order', () => {
    const candidates: GitHubAssignableUser[] = [
      user('aanderson1', 'Alice Anderson'),
      user('dlin1', 'Daniel Lin'),
      user('alittle1', 'Andrew Little'),
      ...Array.from({ length: 17 }, (_, i) => user(`dev_an_${i}`, `Oliver ${i} Anderson`)),
      user('zeta42', 'An Li'),
      user('zeta43', 'An   Li')
    ]

    const result = filterReviewerCandidates(candidates, 'An   Li', null)

    expect(result.slice(0, 2).map((u) => u.login)).toEqual(['zeta42', 'zeta43'])
  })

  it('ranks repeated-word exact and multi-token matches ahead of 20 single-token matches', () => {
    const candidates: GitHubAssignableUser[] = [
      ...Array.from({ length: 20 }, (_, i) => user(`alice_li_${i}`, `User ${i}`)),
      user('li_wei_li', 'Li Wei Li'),
      user('zhou47', 'Li Li')
    ]

    const result = filterReviewerCandidates(candidates, 'Li Li', null)

    expect(result.slice(0, 2).map((u) => u.login)).toEqual(['zhou47', 'li_wei_li'])
  })

  it('ranks whole-word and whole-phrase matches ahead of 20 longer-word prefix matches', () => {
    const surnameCandidates: GitHubAssignableUser[] = [
      ...Array.from({ length: 20 }, (_, i) => user(`lpark_${i}`, `Lisa Park ${i}`)),
      user('wli', 'Wei Li')
    ]
    expect(filterReviewerCandidates(surnameCandidates, 'li', null)[0]?.login).toBe('wli')

    const middleNameCandidates: GitHubAssignableUser[] = [
      ...Array.from({ length: 20 }, (_, i) => user(`alind_${i}`, `An Lindqvist ${i}`)),
      user('mali', 'Mary An Li')
    ]
    expect(filterReviewerCandidates(middleNameCandidates, 'An Li', null)[0]?.login).toBe('mali')
  })

  it('does not reuse one token to satisfy two prefix-related query words', () => {
    const candidates: GitHubAssignableUser[] = [
      ...Array.from({ length: 20 }, (_, i) => user(`jsmith_${i}`, `Lin Smith ${i}`)),
      user('lin_li', 'Lin Li')
    ]

    const result = filterReviewerCandidates(candidates, 'li lin', null)

    expect(result[0]?.login).toBe('lin_li')
  })

  it('ranks exact leading-@ and NFD/NFC matches ahead of 20 looser matches', () => {
    const handleCandidates: GitHubAssignableUser[] = [
      ...Array.from({ length: 20 }, (_, i) => user(`pre_zeta42_${i}`, `Dev ${i}`)),
      user('zeta42', 'An Li')
    ]
    expect(filterReviewerCandidates(handleCandidates, '@zeta42', null)[0]?.login).toBe('zeta42')

    const accentCandidates: GitHubAssignableUser[] = [
      ...Array.from({ length: 20 }, (_, i) =>
        user(`looser_${i}`, `Aljose\u0301 Xgarci\u0301a ${i}`)
      ),
      user('jgarcia', 'Jose\u0301 Garci\u0301a')
    ]
    expect(filterReviewerCandidates(accentCandidates, 'José García', null)[0]?.login).toBe(
      'jgarcia'
    )
    expect(filterReviewerCandidates(accentCandidates, 'jose garcía', null)[0]?.login).toBe(
      'jgarcia'
    )

    const overlappingAccentCandidates: GitHubAssignableUser[] = [
      ...Array.from({ length: 20 }, (_, i) => user(`jose${i}`, `José X${i}`)),
      user('target', 'Jose\u0301 Jose')
    ]
    expect(filterReviewerCandidates(overlappingAccentCandidates, 'Jose José', null)[0]?.login).toBe(
      'target'
    )
  })
})
