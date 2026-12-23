// @vitest-environment happy-dom

import { renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { LeftSidebarAppearanceMode } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { useSidebarAppearanceInSettings } from './use-sidebar-appearance-in-settings'

const visit = (mode: LeftSidebarAppearanceMode) =>
  renderHook(
    (leftSidebarAppearanceMode: LeftSidebarAppearanceMode) =>
      useSidebarAppearanceInSettings({ leftSidebarAppearanceMode }),
    { initialProps: mode }
  )

it('keeps the row until Settings closes after switching from Tinted, and hides it in other modes', () => {
  const first = visit('tinted')
  expect(first.result.current).toBe(true)
  first.rerender('default')
  expect(first.result.current).toBe(true)
  first.unmount()

  expect(visit('default').result.current).toBe(false)
  expect(visit('match-terminal').result.current).toBe(false)
})
