import { useState } from 'react'
import { defineFixture } from '@/component-fixtures/component-fixture'
import { RailPage, RailPageScroll } from '@/components/rail-page/RailPage'
import type { DiscoveredSkill } from '../../../../../shared/skills/discovery/skills'
import { pinFixtureLanguage, waitForFixtureLanguage } from '../skill-fixture-language'
import { SkillsList } from './SkillsList'
import { SkillsPageHeader } from './SkillsPageHeader'
import { SkillsFilterToolbar } from './SkillsFilterToolbar'
import { filterSkills, countSkillsBySource, type SkillsFilterState } from './skills-filter'

const catalog: DiscoveredSkill[] = [
  ['check-notes', 'Check Markdown notes for missing titles and broken references.'],
  ['daily-digest', 'Summarize the day’s notes in a short reading list.'],
  ['index-notes', 'Create a searchable index of notes by topic.'],
  ['release-brief', 'Turn release notes into a short changelog.'],
  ['style-guide', 'Review project notes for consistent language.'],
  ['archive-notes', 'Organize older notes by date and topic.'],
  ['draft-outline', 'Turn research notes into a structured outline.'],
  ['image-resize', 'Prepare image assets for a website.']
].map(([name, description]) => {
  const rootPath = '~/.agents/skills'
  const directoryPath = `${rootPath}/${name}`
  return {
    id: name,
    name,
    description,
    sourceKind: 'home',
    sourceLabel: 'Personal',
    installed: true,
    providers: ['codex'],
    rootPath,
    directoryPath,
    skillFilePath: `${directoryPath}/SKILL.md`,
    updatedAt: Date.UTC(2026, 0, 1)
  }
})

const source = [
  '---',
  'name: check-notes',
  'description: Check Markdown notes for missing titles and broken references.',
  '---',
  '',
  '# Review notes',
  '',
  'Read the Markdown files in the notes directory without changing them.',
  '',
  '## Check each document',
  '',
  '1. Look for a top-level heading.',
  '2. Follow the checklist in references/style.md.',
  '3. Compare the results with scripts/check.py.',
  '',
  '## Report',
  '',
  'Group the findings by file and include the relevant line numbers.'
].join('\n')
const script = [
  'from pathlib import Path',
  '',
  '',
  'def missing_titles(folder: Path):',
  '    for note in folder.rglob("*.md"):',
  '        text = note.read_text(encoding="utf-8")',
  '        if not text.startswith("# "):',
  '            yield note.relative_to(folder)',
  '',
  '',
  'for path in missing_titles(Path("notes")):',
  '    print(path)'
].join('\n')
const files = [
  'SKILL.md',
  'references/style.md',
  'scripts/check.py',
  'scripts/helpers/links.py',
  'templates/report.md'
]
const local = { kind: 'local' } as const
function setup() {
  pinFixtureLanguage('en')
  const runtime = window.api.runtime
  Reflect.set(window.api, 'runtime', {
    ...runtime,
    call: async (request: Parameters<typeof runtime.call>[0]) => {
      if (request.method !== 'skills.previewFile') {
        return runtime.call(request)
      }
      const params = request.params
      const path =
        params && typeof params === 'object' && 'relativePath' in params
          ? params.relativePath
          : undefined
      const single =
        params &&
        typeof params === 'object' &&
        'skillId' in params &&
        params.skillId !== 'check-notes'
      return {
        ok: true,
        result: {
          files: single ? ['SKILL.md'] : files,
          content: single ? '# Daily digest' : path === 'scripts/check.py' ? script : source
        }
      }
    }
  })
}
function noop(): void {}
function Browser() {
  const [filters, setFilters] = useState<SkillsFilterState>({
    query: 'notes',
    sourceKind: 'all',
    agent: 'all'
  })
  const skills = filterSkills(catalog, filters)
  return (
    <div className="h-[32rem] bg-background">
      <RailPage>
        <SkillsPageHeader
          skillCount={catalog.length}
          refreshing={false}
          onRefresh={noop}
          sourceEntries={[]}
          scannedSourceCount={1}
          hostLabel={null}
          onClose={noop}
          onStartShare={noop}
          deleteSupported
          deleteUnsupportedReason={null}
          onStartDelete={noop}
          onInstallFromLink={noop}
          onManageInstalls={noop}
          onOpenSharedLinks={noop}
        />
        <SkillsFilterToolbar
          view="skills"
          filters={filters}
          agentOptions={[]}
          sourceCounts={countSkillsBySource(catalog)}
          totalCount={catalog.length}
          resultCount={skills.length}
          linkCount={0}
          linkCountKnown
          onOpenSharedLinks={noop}
          onSelectSource={(sourceKind) => setFilters({ ...filters, sourceKind })}
          onFiltersChange={setFilters}
        />
        <RailPageScroll
          className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto"
          data-preview-list=""
        >
          <SkillsList
            skills={skills}
            allSkills={catalog}
            local
            runtimeTarget={local}
            ownerHostId="local"
            agentByRootPath={new Map()}
            sourceLabels={new Map()}
            selectedIds={new Set()}
            selectionMode={null}
            deleteSupported
            deleteUnsupportedReason={null}
            onSelectedChange={noop}
            onSelectResults={noop}
            onShare={noop}
            onDelete={noop}
          />
        </RailPageScroll>
      </RailPage>
    </div>
  )
}
const base = { width: 960, render: () => <Browser />, setup }
const paint = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  )
async function openSkill(frame: HTMLElement, id = 'check-notes') {
  await waitForFixtureLanguage(frame, 'en')
  const row = frame.querySelector<HTMLElement>(`[data-skill-row="${id}"]`)
  if (!row) {
    throw new Error('Missing skill')
  }
  row.focus()
  row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await paint()
}
export const list = defineFixture({
  ...base,
  interact: (frame) => waitForFixtureLanguage(frame, 'en')
})
export const instructions = defineFixture({ ...base, interact: (frame) => openSkill(frame) })
export const single = defineFixture({
  ...base,
  interact: (frame) => openSkill(frame, 'daily-digest')
})
export const nested = defineFixture({
  ...base,
  async interact(frame) {
    await openSkill(frame)
    const folder = document.querySelector<HTMLButtonElement>('nav button[title="scripts"]')
    if (!folder) {
      throw new Error('Missing directory')
    }
    folder.click()
    await paint()
    if (document.querySelector('nav button[title="scripts/check.py"]')) {
      throw new Error('Folder did not collapse')
    }
    folder.click()
    await paint()
    folder.focus()
    folder.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    const file = document.querySelector<HTMLButtonElement>('nav button[title="scripts/check.py"]')
    if (!file || document.activeElement !== file) {
      throw new Error('Keyboard navigation failed')
    }
    file.click()
    await paint()
    if (document.querySelector('pre')?.textContent !== script) {
      throw new Error('Wrong preview')
    }
  }
})
