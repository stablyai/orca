import { expect, it } from 'vitest'
import { filterPickerOptions } from './picker-option-search'

it('finds a macOS-decomposed project name from composed text and keeps its spelling', () => {
  const options = [
    { label: 'Việt'.normalize('NFD'), subtitle: '~/code' },
    { label: 'Docs', subtitle: '~/docs' }
  ]
  const find = (query: string): string[] =>
    filterPickerOptions(options, query).map((option) => option.label)
  expect(find(' việt '.normalize('NFC'))).toEqual(['Việt'.normalize('NFD')])
  expect(find('DOC')).toEqual(['Docs'])
})
