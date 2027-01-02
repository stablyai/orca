import { useState } from 'react'
import { loadRendererUiLanguage, i18n } from '@/i18n/i18n'
import { useIntlLocale } from '@/i18n/use-translate'
import type { NewWorkspaceProjectOption } from '@/lib/workspace/creation/new-workspace-project-options'
import type { Repo } from '#shared/repository/repo-types'
import { createGlobalSettingsFixture } from '#shared/settings/global-settings-test-fixture'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { StartPageProjectPicker } from './StartPageProjectPicker'

const repos: Repo[] = [
  ['orca', '/Users/alice/Documents/projects/orca', '#8b5cf6'],
  ['orca', 'build-mac · /Users/build/orca/orca', '#14b8a6'],
  ['orca-site', '/Users/alice/Documents/projects/orca-site', '#64748b'],
  ['orca', 'linux-box · /home/alice/projects/orca', '#0ea5e9'],
  ['agymcp4343.S7Sa', '/private/tmp/agymcp4343.S7Sa', '#f97316'],
  ['platform-api', '/Users/alice/Documents/projects/platform-api', '#ef4444'],
  ['docs', '/Users/alice/Documents/projects/docs', '#22c55e'],
  ['billing', '/Users/alice/Documents/projects/billing', '#eab308'],
  ['mobile', '/Users/alice/Documents/projects/mobile', '#ec4899'],
  ['infra', '/Users/alice/Documents/projects/infra', '#06b6d4']
].map(([displayName, path, badgeColor], index) => ({
  id: `repo-${index}`,
  path,
  displayName,
  badgeColor,
  addedAt: index
}))

const options = repos.map((repo): NewWorkspaceProjectOption => ({
  kind: 'project',
  id: repo.id,
  projectId: repo.id,
  displayName: repo.displayName,
  badgeColor: repo.badgeColor,
  repo,
  detail: repo.path
}))

function Preview(): React.JSX.Element {
  const locale = useIntlLocale()
  const [value, setValue] = useState<string | null>('repo-0')
  return (
    <div className="h-[620px]">
      <StartPageProjectPicker
        // The combobox memoizes its section headings, so remount once the language loads.
        key={locale}
        scope="fixture"
        disabled={false}
        chatSelected={value === null}
        onChat={() => setValue(null)}
        options={options}
        projects={{ ranked: options, recentIds: options.slice(0, 9).map(({ id }) => id) }}
        value={value}
        onValueChange={setValue}
        onAddProject={() => {}}
        onManageProjects={() => {}}
        onManageProject={() => {}}
      />
    </div>
  )
}

function openMenu(uiLanguage: 'en' | 'zh', pinnedProjectIds: string[] = []) {
  return defineFixture({
    width: 760,
    store: { settings: createGlobalSettingsFixture({ uiLanguage }), repos, pinnedProjectIds },
    render: () => <Preview />,
    interact: async (frame) => {
      await i18n.changeLanguage(await loadRendererUiLanguage(uiLanguage))
      await new Promise(requestAnimationFrame)
      await new Promise(requestAnimationFrame)
      frame.querySelector<HTMLButtonElement>('button[data-project-combobox-root]')?.click()
    }
  })
}

export const openChinese = openMenu('zh')
export const openEnglish = openMenu('en')
export const openPinned = openMenu('en', ['repo-5', 'repo-2'])

export const chips = defineFixture({
  width: 700,
  store: { settings: createGlobalSettingsFixture(), repos, pinnedProjectIds: ['repo-5', 'repo-7'] },
  render: () => (
    <div className="bg-chat-canvas pt-16">
      <Preview />
    </div>
  )
})
