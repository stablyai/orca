// @vitest-environment happy-dom
import { render, cleanup } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { useTabCreateMenuOpenBodyFlag } from './use-tab-create-menu-body-flag'

function MenuHost({ open }: { open: boolean }) {
  useTabCreateMenuOpenBodyFlag(open)
  return null
}

describe('useTabCreateMenuOpenBodyFlag', () => {
  afterEach(() => {
    cleanup()
    document.body.removeAttribute('data-tab-create-menu-open')
  })

  it('ref-counts open menus on document.body and clears on close or unmount', () => {
    expect(document.body.hasAttribute('data-tab-create-menu-open')).toBe(false)

    const first = render(<MenuHost open />)
    expect(document.body.hasAttribute('data-tab-create-menu-open')).toBe(true)

    const second = render(<MenuHost open />)
    expect(document.body.hasAttribute('data-tab-create-menu-open')).toBe(true)

    // Closing the first menu keeps the attribute while the second remains open.
    first.rerender(<MenuHost open={false} />)
    expect(document.body.hasAttribute('data-tab-create-menu-open')).toBe(true)

    // Unmounting the last open menu clears the attribute cleanly.
    second.unmount()
    expect(document.body.hasAttribute('data-tab-create-menu-open')).toBe(false)
  })
})
