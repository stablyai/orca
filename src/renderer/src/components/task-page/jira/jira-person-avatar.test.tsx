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

function imageSrc(container: HTMLElement): string | null | undefined {
  return container.querySelector('img')?.getAttribute('src')
}

describe('JiraPersonAvatar', () => {
  it('loads the Jira avatar URL first, then the authenticated image, then initials', () => {
    const { container } = render(
      <JiraPersonAvatar user={user} target={{ kind: 'local' }} className="size-5" />
    )
    expect(imageSrc(container)).toBe(user.avatarUrl)
    fireEvent.error(container.querySelector('img')!)
    expect(imageSrc(container)).toBe(user.avatarImageUrl)
    fireEvent.error(container.querySelector('img')!)
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).toBe('A')
  })

  it('shows initials when the Jira avatar URL fails and no image target is known', () => {
    const { container } = render(<JiraPersonAvatar user={user} target={null} className="size-5" />)
    expect(imageSrc(container)).toBe(user.avatarUrl)
    fireEvent.error(container.querySelector('img')!)
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).toBe('A')
  })
})
