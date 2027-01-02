import React from 'react'
import { describe, expect, it } from 'vitest'
import { findActiveAccountElement } from './AccountUsageList'

function FakeRow({ label, active }: { label: string; active: boolean }): React.JSX.Element {
  return (
    <div data-current={active ? 'true' : undefined}>
      <span>{label}</span>
    </div>
  )
}

describe('findActiveAccountElement', () => {
  it('returns the active account element when present among multiple rows', () => {
    const active = <FakeRow key="b" label="Work" active />
    const found = findActiveAccountElement([
      <FakeRow key="a" label="Personal" active={false} />,
      active,
      <FakeRow key="c" label="Team" active={false} />
    ])

    expect(found).not.toBeNull()
    expect(found?.props).toMatchObject({ label: 'Work', active: true })
  })

  it('finds the active account nested inside a React Fragment', () => {
    const found = findActiveAccountElement(
      <>
        <FakeRow label="Personal" active={false} />
        <>
          <FakeRow label="Current" active />
        </>
      </>
    )

    expect(found).not.toBeNull()
    expect(found?.props).toMatchObject({ label: 'Current', active: true })
  })

  it('returns null when no account is marked active', () => {
    const found = findActiveAccountElement([
      <FakeRow key="a" label="Personal" active={false} />,
      <FakeRow key="b" label="Work" active={false} />
    ])

    expect(found).toBeNull()
  })

  it('ignores non-element children safely', () => {
    const found = findActiveAccountElement([null, false, 'text', undefined])
    expect(found).toBeNull()
  })
})
