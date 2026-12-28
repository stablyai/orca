import { expect, it } from 'vitest'
import { createDetachedNativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import { foldsForNewWindow, readWindowFolds } from './window-folds'

it('distinguishes an explicitly opened last folder from an absent handoff when seeding a window', () => {
  const settings = createDetachedNativeSettingsProjection('/home/me')
  const seed = (folded: boolean, handoffFolded?: boolean) => {
    settings.applyUi({
      ...settings.getUI(),
      collapsedGroups: ['project:kept'],
      botSidebarFolders: {
        folders: [{ id: 'team', name: 'Team', keys: ['local/bot'], folded, handoffFolded }]
      }
    })
    return foldsForNewWindow(
      [{ kind: 'bot', hostId: 'local', botId: 'bot', homeWorkspaceKey: 'folder:home' }],
      () => 'main',
      (key) => readWindowFolds(key, settings)
    ).collapsedGroups
  }
  expect(seed(true)).toEqual(['project:kept', 'bot-folder:team'])
  expect(seed(true, false)).toEqual(['project:kept'])
  expect(seed(false, true)).toEqual(['project:kept', 'bot-folder:team'])
  expect(seed(false)).toEqual(['project:kept'])
})
