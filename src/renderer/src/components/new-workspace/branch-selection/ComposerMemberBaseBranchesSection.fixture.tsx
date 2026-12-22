import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { Project } from '../../../../../shared/project/project-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { ComposerMemberBaseBranchesSection } from './ComposerMemberBaseBranchesSection'

const NAMES = ['api', 'web', 'mobile', 'docs', 'infra', 'billing']

const repos: Repo[] = NAMES.map((name) => ({
  id: `repo-${name}`,
  path: `/src/${name}`,
  displayName: name,
  badgeColor: 'var(--muted-foreground)',
  addedAt: 0
}))

const project: Project = {
  id: 'project-platform',
  displayName: 'platform',
  badgeColor: 'var(--muted-foreground)',
  isStandalone: true,
  sourceRepoIds: repos.map((repo) => repo.id),
  createdAt: 0,
  updatedAt: 0,
  members: NAMES.map((name) => ({
    id: `member-${name}`,
    displayName: name,
    kind: 'git' as const,
    repoId: `repo-${name}`,
    sourcePath: `/src/${name}`
  }))
}

function expand(frame: HTMLElement): void {
  frame.querySelector<HTMLButtonElement>('button[aria-expanded]')?.click()
}

function typeFilter(frame: HTMLElement, text: string): void {
  const input = frame.querySelector<HTMLInputElement>('input[type="text"]')
  if (!input) {
    return
  }
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, text)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

const base = {
  width: 420,
  store: { repos, projects: [project] },
  render: () => (
    <ComposerMemberBaseBranchesSection
      projectId={project.id}
      repoId="repo-api"
      executionHostId={null}
      isVm={false}
    />
  )
}

export const expanded = defineFixture({
  ...base,
  interact: async (frame: HTMLElement) => {
    expand(frame)
  }
})

export const filtered = defineFixture({
  ...base,
  interact: async (frame: HTMLElement) => {
    expand(frame)
    await new Promise((resolve) => setTimeout(resolve, 50))
    typeFilter(frame, 'B')
  }
})

function clickButton(frame: HTMLElement, label: string): void {
  Array.from(frame.querySelectorAll<HTMLButtonElement>('button'))
    .find((button) => button.textContent?.trim() === label)
    ?.click()
}

const pause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 50))

export const clearedAll = defineFixture({
  ...base,
  interact: async (frame: HTMLElement) => {
    expand(frame)
    await pause()
    typeFilter(frame, 'B')
    await pause()
    clickButton(frame, 'Clear all')
  }
})

export const reselectedAll = defineFixture({
  ...base,
  interact: async (frame: HTMLElement) => {
    expand(frame)
    await pause()
    clickButton(frame, 'Clear all')
    await pause()
    typeFilter(frame, 'B')
    await pause()
    clickButton(frame, 'Select all')
    await pause()
    typeFilter(frame, '')
  }
})
