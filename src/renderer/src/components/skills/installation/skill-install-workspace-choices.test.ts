import { expect, it } from 'vitest'
import { searchSkillInstallWorkspaceChoices } from './skill-install-workspace-choices'

it('finds a macOS-decomposed workspace name from composed text and keeps its spelling', () => {
  const choices = [
    { id: 'f1', label: 'Việt'.normalize('NFD'), kind: 'folder' as const },
    { id: 'w1', label: 'docs', kind: 'worktree' as const }
  ]
  const find = (query: string): string[] =>
    searchSkillInstallWorkspaceChoices(choices, query).map((choice) => choice.label)
  expect(find('việt folder'.normalize('NFC'))).toEqual(['Việt'.normalize('NFD')])
  expect(find('DOCS git')).toEqual(['docs'])
})
