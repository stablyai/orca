import React from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { LibraryView } from './LibraryView'
import type { LibraryItem } from './library-model'

const ITEMS: LibraryItem[] = [
  {
    id: 'org:knowledge/onboarding.md',
    source: 'org',
    kind: 'knowledge',
    path: 'knowledge/onboarding.md',
    title: 'Team onboarding',
    summary: 'How new teammates get access, tools and a first task.',
    body: '# Team onboarding\n\nRequest access, install the desktop app, then pick a starter task from the board.'
  },
  {
    id: 'repo:web:knowledge/deploys.md',
    source: 'repo:web',
    kind: 'knowledge',
    path: 'knowledge/deploys.md',
    title: 'Deploy runbook',
    summary: 'Steps to ship the web app and roll back safely.',
    body: '# Deploy runbook\n\nMerge to main, wait for CI, promote the build, watch the dashboards for ten minutes.'
  },
  {
    id: 'org:knowledge/glossary.md',
    source: 'org',
    kind: 'knowledge',
    path: 'knowledge/glossary.md',
    title: 'Glossary',
    summary: 'Shared vocabulary used across projects.',
    body: '# Glossary\n\nWorktree, lane, review gate.'
  },
  {
    id: 'org:rules/review.md',
    source: 'org',
    kind: 'rule',
    path: 'rules/review.md',
    title: 'Review rules',
    summary: 'Every change gets a second pair of eyes.',
    body: '# Review rules\n\nKeep pull requests small and describe the why.'
  }
]

function Frame({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <div className="flex h-[420px] bg-background">{children}</div>
}

export const populated = defineFixture({
  width: 960,
  render: () => (
    <Frame>
      <LibraryView items={ITEMS} />
    </Frame>
  )
})

export const searchResult = defineFixture({
  width: 960,
  render: () => (
    <Frame>
      <LibraryView items={ITEMS} initialQuery="deploy" />
    </Frame>
  )
})

export const empty = defineFixture({
  width: 960,
  render: () => (
    <Frame>
      <LibraryView items={[]} />
    </Frame>
  )
})
