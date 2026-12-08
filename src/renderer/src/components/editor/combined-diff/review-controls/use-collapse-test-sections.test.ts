// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { useCollapseTestSections } from './use-collapse-test-sections'

const section = (path: string) => ({ key: path, path, collapsed: false })

it('keeps test sections collapsed when a rebuild reopens them', () => {
  let sections = [section('src/app.test.ts'), section('src/app.ts')]
  const toggleSection = (index: number): void => {
    sections = sections.map((s, i) => (i === index ? { ...s, collapsed: !s.collapsed } : s))
  }
  const props = { hide: true, toggleSection, contentKey: 'rebuild-view' }
  const { rerender } = renderHook((p) => useCollapseTestSections(p), {
    initialProps: { ...props, sections, generation: 0 }
  })
  expect(sections.map((s) => s.collapsed)).toEqual([true, false])

  sections = sections.map((s) => ({ ...s, collapsed: false }))
  rerender({ ...props, sections, generation: 1 })
  expect(sections.map((s) => s.collapsed)).toEqual([true, false])
})
