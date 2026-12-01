import { describe, expect, it } from 'vitest'
import { usageLimitStopBadgeLabel } from './BotUsageLimitMark'

// Titles and details are the shipped catalog values for bots.usageLimit.reachedTitle / resumesDetail / resetsDetail.
describe('usage-limit badge accessible name', () => {
  it('stops an English title with a period and a space', () => {
    expect(
      usageLimitStopBadgeLabel({ title: 'Usage limit reached', detail: 'Resumes 3:00 PM' })
    ).toBe('Usage limit reached. Resumes 3:00 PM')
  })

  it('stops a Chinese title with a full-width period and no space', () => {
    expect(usageLimitStopBadgeLabel({ title: '已达使用上限', detail: '恢复时间：15:00' })).toBe(
      '已达使用上限。恢复时间：15:00'
    )
  })

  it('stops a Japanese title with a full-width period and no space', () => {
    expect(
      usageLimitStopBadgeLabel({ title: '使用上限に達しました', detail: 'リセット: 15:00' })
    ).toBe('使用上限に達しました。リセット: 15:00')
  })

  it('keeps the period and space Korean uses between sentences', () => {
    expect(usageLimitStopBadgeLabel({ title: '사용 한도에 도달함', detail: '재개: 15:00' })).toBe(
      '사용 한도에 도달함. 재개: 15:00'
    )
  })

  it('adds no second stop when the title already ends in one', () => {
    expect(usageLimitStopBadgeLabel({ title: '已达使用上限。', detail: '恢复时间：15:00' })).toBe(
      '已达使用上限。恢复时间：15:00'
    )
    expect(
      usageLimitStopBadgeLabel({ title: 'Usage limit reached!', detail: 'Resets tomorrow' })
    ).toBe('Usage limit reached! Resets tomorrow')
  })

  it('keeps an untranslated English title spaced beside a Chinese detail', () => {
    expect(
      usageLimitStopBadgeLabel({ title: 'Usage limit reached', detail: '恢复时间：15:00' })
    ).toBe('Usage limit reached. 恢复时间：15:00')
  })
})
