// @vitest-environment happy-dom
import { createElement } from 'react'
import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import {
  NativeChatUploadPendingDisc,
  NativeChatUploadProgressRing
} from './NativeChatUploadProgressRing'

describe('NativeChatUploadPendingDisc', () => {
  it('matches the 26x26 r=10 SVG ring geometry of NativeChatUploadProgressRing inside the shared thumbnail disc', () => {
    const { container: pendingContainer } = render(createElement(NativeChatUploadPendingDisc))
    const { container: progressContainer } = render(
      createElement(NativeChatUploadProgressRing, {
        state: { status: 'uploading', sentBytes: 50, totalBytes: 100, requestId: 'req-1' },
        label: 'Uploading image'
      })
    )

    const pendingWrapper = pendingContainer.firstElementChild
    expect(pendingWrapper).not.toBeNull()
    expect(pendingWrapper?.getAttribute('class')).toContain('size-[26px]')
    expect(pendingWrapper?.getAttribute('class')).toContain('rounded-full')
    expect(pendingWrapper?.getAttribute('class')).toContain('bg-background/85')

    const pendingSvg = pendingContainer.querySelector('svg')
    const progressSvg = progressContainer.querySelector('svg')
    expect(pendingSvg).not.toBeNull()
    expect(progressSvg).not.toBeNull()
    expect(pendingSvg?.getAttribute('viewBox')).toBe('0 0 26 26')
    expect(pendingSvg?.getAttribute('viewBox')).toBe(progressSvg?.getAttribute('viewBox'))
    expect(pendingSvg?.getAttribute('class')).toContain('size-[26px]')
    expect(pendingSvg?.getAttribute('class')).toContain('motion-safe:animate-spin')
    expect(pendingSvg?.querySelector('path')).toBeNull()

    const pendingCircles = Array.from(pendingSvg?.querySelectorAll('circle') ?? [])
    const progressCircles = Array.from(progressSvg?.querySelectorAll('circle') ?? [])
    expect(pendingCircles).toHaveLength(2)
    expect(progressCircles).toHaveLength(2)

    for (const [index, circle] of pendingCircles.entries()) {
      expect(circle.getAttribute('cx')).toBe('13')
      expect(circle.getAttribute('cy')).toBe('13')
      expect(circle.getAttribute('r')).toBe('10')
      expect(circle.getAttribute('stroke-width')).toBe('2')
      expect(circle.getAttribute('r')).toBe(progressCircles[index].getAttribute('r'))
    }

    expect(pendingCircles[0].getAttribute('class')).toContain('stroke-foreground/20')
    expect(pendingCircles[1].getAttribute('class')).toContain('stroke-foreground')
    expect(pendingCircles[1].getAttribute('stroke-linecap')).toBe('round')

    const expectedCircumference = 2 * Math.PI * 10
    expect(Number(pendingCircles[1].getAttribute('stroke-dasharray'))).toBeCloseTo(
      expectedCircumference,
      4
    )
    expect(Number(pendingCircles[1].getAttribute('stroke-dashoffset'))).toBeCloseTo(
      expectedCircumference * 0.72,
      4
    )
  })
})
