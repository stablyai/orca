import { expect, it } from 'vitest'
import { createDetachedNativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import { foldsForNewWindow, readWindowFolds } from './window-folds'

it('seeds a new window from live folds even when the last folder opened before the UI mirror updated', () => {
  const settings = createDetachedNativeSettingsProjection('/home/me')
  settings.applyUi({
    ...settings.getUI(),
    collapsedGroups: ['project:kept'],
    botSidebarFolders: {
      folders: [{ id: 'team', name: 'Team', keys: ['local/bot'], folded: true }]
    }
  })
  const seed = (live?: string[]) =>
    foldsForNewWindow(
      [{ kind: 'bot', hostId: 'local', botId: 'bot', homeWorkspaceKey: 'folder:home' }],
      () => 'main',
      (key) => readWindowFolds(key, settings, live)
    ).collapsedGroups
  expect(seed()).toEqual(['project:kept', 'bot-folder:team'])
  expect(seed([])).toEqual(['project:kept'])
  settings.applyUi({ ...settings.getUI(), botSidebarFolders: { folders: [] } })
  expect(seed(['bot-folder:team'])).toEqual(['project:kept', 'bot-folder:team'])
  expect(seed()).toEqual(['project:kept'])
})
