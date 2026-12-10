// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { JiraPersonAvatar } from './jira-person-avatar'

const REFERENCE = '0b8a2e64-3f1c-4d6e-9a7b-1c2d3e4f5a6b'
const user = {
  accountId: 'ada',
  displayName: 'Ada Lovelace',
  avatarUrl: 'https://jira.example.test/secure/useravatar?avatarId=1',
  avatarImageUrl: `orca-jira-image://attachment/${REFERENCE}`
}

afterEach(cleanup)

describe('JiraPersonAvatar', () => {
  it('falls back to the Jira avatar URL, then initials, when the authenticated image fails', () => {
    const { container } = render(
      <JiraPersonAvatar user={user} target={{ kind: 'local' }} className="size-5" />
    )
    const authenticated = container.querySelector('img')
    expect(authenticated?.getAttribute('src')).toBe(user.avatarImageUrl)
    fireEvent.error(authenticated!)
    const raw = container.querySelector('img')
    expect(raw?.getAttribute('src')).toBe(user.avatarUrl)
    fireEvent.error(raw!)
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).toBe('A')
  })

  it('uses the Jira avatar URL when no image target is known', () => {
    const { container } = render(<JiraPersonAvatar user={user} target={null} className="size-5" />)
    expect(container.querySelector('img')?.getAttribute('src')).toBe(user.avatarUrl)
  })
})
