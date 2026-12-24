import { expect, it } from 'vitest'
import { nativeChatFindExcerpt } from './native-chat-find-query'

it('shows only the part of a long command around the match', () => {
  const lines = (count: number): string => 'plant the 🌱 bed\n'.repeat(count)
  const command = `cat <<'EOF'\n${lines(150)}Water İZMİR now\n${lines(150)}EOF`
  const excerpt = nativeChatFindExcerpt(command, 'water')!
  expect(excerpt).toMatch(/^….*\nWater İZMİR now\n.*…$/s)
  expect(excerpt.length).toBeLessThan(260)
  expect(excerpt.isWellFormed()).toBe(true)

  const afterWideningLetters = `${'İ'.repeat(500)} harvest ${'x'.repeat(500)}`
  expect(nativeChatFindExcerpt(afterWideningLetters, 'HARVEST')).toContain(' harvest ')
  expect(nativeChatFindExcerpt('cd /repo && make web', 'repo')).toBe('cd /repo && make web')
  expect(nativeChatFindExcerpt(command, 'harvest')).toBeNull()
})
