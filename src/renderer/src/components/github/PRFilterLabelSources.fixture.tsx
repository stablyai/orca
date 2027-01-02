import React, { useState } from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import PRFilterDropdowns from './PRFilterDropdowns'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { parseTaskQuery } from '../../../../shared/work-items/task-query'
import { clearGitHubSlugMetadataCache } from '@/lib/work-items/github/useGitHubSlugMetadata'
import { patchGitHubTaskQuery } from '../task-page/github/listing/task-page-pr-chips'

const LABELS_BY_REPO: Record<string, Record<string, string>> = {
  'acme/web': { bug: 'd73a4a', documentation: '0075ca', enhancement: 'a2eeef' },
  'acme/api': { 'agent:queued': 'fbca04', Bug: 'b60205', 'needs-info': 'd876e3' },
  'acme/mobile': { 'needs-triage': 'e99695', 'platform: ios': '5319e7' }
}

function stubLabels(failingSlug?: string): void {
  // The screenshot page is reused, so another fixture's labels may still be cached.
  clearGitHubSlugMetadataCache()
  window.api.gh.listLabelsBySlug = async ({ owner, repo }) => {
    if (`${owner}/${repo}` === failingSlug) {
      return { ok: false, error: { type: 'network_error', message: 'Could not reach GitHub' } }
    }
    const labelColors = LABELS_BY_REPO[`${owner}/${repo}`]
    return { ok: true, labels: Object.keys(labelColors), labelColors }
  }
  window.api.gh.listAssignableUsersBySlug = async () => ({ ok: true, users: [] })
}

function LabelFilterFixture({
  initialQuery = 'is:issue is:open'
}: {
  initialQuery?: string
}): React.JSX.Element {
  const [query, setQuery] = useState(initialQuery)
  return (
    <div className="flex min-h-[440px] justify-end bg-background p-3 text-foreground">
      <PRFilterDropdowns
        parsed={parseTaskQuery(query)}
        defaultFilters={parseTaskQuery('is:issue is:open')}
        activeCount={0}
        kind="issues"
        authorLogins={[]}
        labelSources={Object.keys(LABELS_BY_REPO).map((slug) => {
          const [owner, repo] = slug.split('/')
          return { repository: { owner, repo }, target: { kind: 'local' } }
        })}
        primarySlug={{ owner: 'acme', repo: 'web' }}
        onChange={(change) => setQuery((current) => patchGitHubTaskQuery(current, change))}
      />
    </div>
  )
}

const settle = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function openLabelSection(frame: HTMLElement): Promise<void> {
  frame.querySelector<HTMLButtonElement>('[data-rail-page-filter]')?.click()
  await settle(80)
  // Rows are author, label, assignee; index them because their text is localized.
  document.querySelectorAll<HTMLElement>('[data-slot="popover-content"] button')[1]?.click()
  await settle(120)
}

const store = { settings: { ...getDefaultSettings('/home/dev'), uiLanguage: 'en' as const } }

export const threeRepos = defineFixture({
  width: 380,
  store,
  setup: () => stubLabels(),
  render: () => <LabelFilterFixture />,
  interact: openLabelSection
})

// The second repo spells the selected label `Bug`; the first spells it `bug`.
export const oneRepoFailsWithSelection = defineFixture({
  width: 380,
  store,
  setup: () => stubLabels('acme/mobile'),
  render: () => <LabelFilterFixture initialQuery="is:issue is:open label:Bug" />,
  interact: openLabelSection
})
