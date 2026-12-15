import { expect, it } from 'vitest'
import { assignUniqueSegments } from './member-folder-names'

it('keeps Unicode member paths distinct and contained after trimming and truncation', () => {
  const names = [
    '商城',
    '后端',
    '接口-api',
    'Café',
    'CAFE\u0301',
    '-..',
    '-.git',
    'my--repo',
    '搜'.repeat(100),
    '搜'.repeat(101)
  ]
  const members = assignUniqueSegments(names.map((displayName) => ({ displayName })))
  expect(members.map((member) => member.segment)).toEqual([
    '商城',
    '后端',
    '接口-api',
    'Café',
    'CAFÉ-2',
    'member-6',
    'git',
    'my--repo',
    '搜'.repeat(80),
    `${'搜'.repeat(80)}-2`
  ])
})
