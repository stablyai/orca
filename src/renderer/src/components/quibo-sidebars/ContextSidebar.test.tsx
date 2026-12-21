// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ContextSidebar } from './ContextSidebar'

const { openLibraryPage } = vi.hoisted(() => ({ openLibraryPage: vi.fn() }))

vi.mock('@/store/actions', () => ({ appStoreActions: { openLibraryPage } }))

afterEach(() => {
  cleanup()
  openLibraryPage.mockClear()
})

describe('Factory sidebar Library entry', () => {
  it('opens the Library page from the Factory sidebar', () => {
    render(<ContextSidebar kind="factory" />)

    fireEvent.click(screen.getByRole('button', { name: 'Library' }))

    expect(openLibraryPage).toHaveBeenCalledTimes(1)
  })
})
